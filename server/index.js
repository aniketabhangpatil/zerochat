
import 'dotenv/config';
import express from 'express';
import http from 'node:http';
import cors from 'cors';
import helmet from 'helmet';
import { Server } from 'socket.io';
import { randomBytes, createHash, randomInt } from 'node:crypto';
import { pool, initializeDatabase } from './db.js';

const PORT = Number(process.env.PORT || 5000);
const CLIENT_ORIGIN = process.env.CLIENT_ORIGIN || 'http://localhost:5173';
const ROOM_TTL_HOURS = Math.max(1, Number(process.env.ROOM_TTL_HOURS || 24));
const RECONNECT_GRACE_MS = Math.max(5, Number(process.env.RECONNECT_GRACE_SECONDS || 30)) * 1000;

const MAX_IMAGE_SIZE = 5 * 1024 * 1024;
const MAX_IMAGE_PACKET = 8 * 1024 * 1024;

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const roomsInMemory = new Map();
const socketSessions = new Map();

const hash = (value) => createHash('sha256').update(value).digest('hex');

const makeCode = () =>
  Array.from({ length: 8 }, () => CODE_CHARS[randomInt(CODE_CHARS.length)]).join('');

const makeToken = () => randomBytes(32).toString('base64url');

const safeCode = (value) =>
  String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);

const app = express();

app.use(helmet({
  crossOriginResourcePolicy: { policy: 'cross-origin' }
}));

app.use(cors({ origin: CLIENT_ORIGIN }));

app.use(express.json({ limit: '10kb' }));

app.get('/api/health', (_req, res) =>
  res.json({ ok: true, service: 'ghostchat' })
);

const server = http.createServer(app);

const io = new Server(server, {
  cors: {
    origin: CLIENT_ORIGIN,
    methods: ['GET', 'POST']
  },
  maxHttpBufferSize: MAX_IMAGE_PACKET,
  pingInterval: 25000,
  pingTimeout: 20000
});

async function getRoomByCode(code) {
  const [rows] = await pool.execute(
    'SELECT id, expires_at FROM rooms WHERE code_hash = ? AND expires_at > UTC_TIMESTAMP(3) LIMIT 1',
    [hash(code)]
  );

  return rows[0] || null;
}

async function getParticipant(roomId, token) {
  const [rows] = await pool.execute(
    'SELECT id, room_id, slot FROM participants WHERE room_id = ? AND token_hash = ? LIMIT 1',
    [roomId, hash(token)]
  );

  return rows[0] || null;
}

async function roomExists(roomId) {
  const [rows] = await pool.execute(
    'SELECT id FROM rooms WHERE id = ? AND expires_at > UTC_TIMESTAMP(3) LIMIT 1',
    [roomId]
  );

  return rows.length > 0;
}

function statusFor(roomId, slot) {
  const sessions = [...socketSessions.values()].filter(
    s => s.roomId === roomId && s.slot === slot
  );

  if (sessions.some(s => s.connected)) return 'online';
  if (sessions.some(s => s.reconnecting)) return 'reconnecting';

  return 'offline';
}

function emitPresence(roomId) {
  const room = roomsInMemory.get(String(roomId));
  const participants = room?.participants || {};

  io.to(String(roomId)).emit('presence', {
    selfManaged: true,
    participants: {
      1: participants[1] ? statusFor(roomId, 1) : 'waiting',
      2: participants[2] ? statusFor(roomId, 2) : 'waiting'
    }
  });
}

async function removeRoom(roomId, reason = 'ended') {
  await pool.execute('DELETE FROM rooms WHERE id = ?', [roomId]);

  roomsInMemory.delete(String(roomId));

  io.to(String(roomId)).emit('room-ended', { reason });

  io.in(String(roomId)).socketsLeave(String(roomId));

  for (const [sid, session] of socketSessions) {
    if (session.roomId === Number(roomId)) {
      clearTimeout(session.graceTimer);
      socketSessions.delete(sid);
    }
  }
}

function attachSession(socket, roomId, slot, participantId) {
  socket.join(String(roomId));

  socketSessions.set(socket.id, {
    roomId: Number(roomId),
    slot: Number(slot),
    participantId,
    connected: true,
    reconnecting: false,
    graceTimer: null
  });

  const memoryRoom = roomsInMemory.get(String(roomId)) || {
    messages: [],
    participants: {}
  };

  memoryRoom.participants[slot] = true;

  roomsInMemory.set(String(roomId), memoryRoom);

  emitPresence(roomId);
}

function replyError(ack, message) {
  if (typeof ack === 'function') {
    ack({ ok: false, error: message });
  }
}

// Validate image content, size and actual file signature.
function validateImage(imageData, mimeType) {
  if (typeof imageData !== 'string') {
    return { ok: false, error: 'Invalid image data.' };
  }

  const match = imageData.match(
    /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/
  );

  if (!match) {
    return {
      ok: false,
      error: 'Only JPG, PNG and WEBP images are supported.'
    };
  }

  const detectedMime = match[1];
  const base64 = match[2];

  if (mimeType !== detectedMime) {
    return { ok: false, error: 'Image type validation failed.' };
  }

  const bytes = Buffer.from(base64, 'base64');

  if (!bytes.length || bytes.length > MAX_IMAGE_SIZE) {
    return {
      ok: false,
      error: 'Image size must be 5 MB or less.'
    };
  }

  // Check the actual image signature.
  let validSignature = false;

  if (detectedMime === 'image/jpeg') {
    validSignature =
      bytes.length >= 3 &&
      bytes[0] === 0xff &&
      bytes[1] === 0xd8 &&
      bytes[2] === 0xff;
  }

  if (detectedMime === 'image/png') {
    validSignature =
      bytes.length >= 8 &&
      bytes.subarray(0, 8).equals(
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
      );
  }

  if (detectedMime === 'image/webp') {
    validSignature =
      bytes.length >= 12 &&
      bytes.toString('ascii', 0, 4) === 'RIFF' &&
      bytes.toString('ascii', 8, 12) === 'WEBP';
  }

  if (!validSignature) {
    return {
      ok: false,
      error: 'The uploaded file is not a valid supported image.'
    };
  }

  return { ok: true, bytes };
}

io.on('connection', (socket) => {

  // CREATE ROOM
  socket.on('create-room', async (_payload, ack) => {
    try {
      let code;
      let result;

      for (let attempt = 0; attempt < 5; attempt++) {
        code = makeCode();

        const token = makeToken();
        const conn = await pool.getConnection();

        try {
          await conn.beginTransaction();

          const [insert] = await conn.execute(
            'INSERT INTO rooms (code_hash, expires_at) VALUES (?, DATE_ADD(UTC_TIMESTAMP(3), INTERVAL ? HOUR))',
            [hash(code), ROOM_TTL_HOURS]
          );

          const roomId = insert.insertId;

          const [participant] = await conn.execute(
            'INSERT INTO participants (room_id, slot, token_hash) VALUES (?, 1, ?)',
            [roomId, hash(token)]
          );

          await conn.commit();

          result = {
            roomId,
            participantId: participant.insertId,
            token
          };

          break;

        } catch (err) {
          await conn.rollback();

          if (err.code !== 'ER_DUP_ENTRY') throw err;

        } finally {
          conn.release();
        }
      }

      if (!result) {
        throw new Error('Could not create a unique room. Please try again.');
      }

      attachSession(socket, result.roomId, 1, result.participantId);

      ack?.({
        ok: true,
        code,
        resumeToken: result.token,
        slot: 1,
        expiresInHours: ROOM_TTL_HOURS
      });

    } catch (err) {
      console.error('create-room:', err.message);
      replyError(ack, 'Unable to create a room. Check the server and database.');
    }
  });

  // JOIN ROOM
  socket.on('join-room', async ({ code: rawCode } = {}, ack) => {
    const code = safeCode(rawCode);

    if (code.length !== 8) {
      return replyError(ack, 'Enter the complete 8-character chat code.');
    }

    const conn = await pool.getConnection();

    try {
      await conn.beginTransaction();

      const [rooms] = await conn.execute(
        'SELECT id FROM rooms WHERE code_hash = ? AND expires_at > UTC_TIMESTAMP(3) FOR UPDATE',
        [hash(code)]
      );

      if (!rooms.length) {
        await conn.rollback();
        return replyError(ack, 'That code is invalid, ended or expired.');
      }

      const roomId = rooms[0].id;

      const [existing] = await conn.execute(
        'SELECT slot FROM participants WHERE room_id = ? ORDER BY slot',
        [roomId]
      );

      if (existing.length >= 2) {
        await conn.rollback();
        return replyError(ack, 'This chat already has two participants.');
      }

      const slot = existing.some(p => Number(p.slot) === 1) ? 2 : 1;
      const token = makeToken();

      const [insert] = await conn.execute(
        'INSERT INTO participants (room_id, slot, token_hash) VALUES (?, ?, ?)',
        [roomId, slot, hash(token)]
      );

      await conn.commit();

      attachSession(socket, roomId, slot, insert.insertId);

      ack?.({
        ok: true,
        resumeToken: token,
        slot
      });

    } catch (err) {
      await conn.rollback();

      console.error('join-room:', err.message);

      replyError(ack, 'Unable to join this room. Please try again.');

    } finally {
      conn.release();
    }
  });

  // RESUME ROOM
  socket.on('resume-room', async ({ code: rawCode, resumeToken } = {}, ack) => {
    const code = safeCode(rawCode);

    if (
      code.length !== 8 ||
      typeof resumeToken !== 'string' ||
      resumeToken.length < 30
    ) {
      return replyError(ack, 'Your saved reconnect details are invalid.');
    }

    try {
      const room = await getRoomByCode(code);

      if (!room) {
        return replyError(ack, 'This chat has ended or expired. Start a new conversation.');
      }

      const participant = await getParticipant(room.id, resumeToken);

      if (!participant) {
        return replyError(ack, 'Reconnect authorization failed.');
      }

      const memoryRoom = roomsInMemory.get(String(room.id)) || {
        messages: [],
        participants: {}
      };

      roomsInMemory.set(String(room.id), memoryRoom);

      attachSession(socket, room.id, participant.slot, participant.id);

      ack?.({
        ok: true,
        slot: Number(participant.slot)
      });

      emitPresence(room.id);

    } catch (err) {
      console.error('resume-room:', err.message);
      replyError(ack, 'Could not reconnect. Please try again.');
    }
  });

  // SEND TEXT MESSAGE
  socket.on('send-message', ({ text: message } = {}, ack) => {
    const session = socketSessions.get(socket.id);

    const clean = typeof message === 'string' ? message.trim() : '';

    if (!session || !session.connected) {
      return replyError(ack, 'You are not connected to a chat.');
    }

    if (!clean) {
      return replyError(ack, 'Message cannot be empty.');
    }

    if (clean.length > 2000) {
      return replyError(ack, 'Messages must be 2,000 characters or fewer.');
    }

    const room = roomsInMemory.get(String(session.roomId));

    if (!room) {
      return replyError(ack, 'This chat is no longer active.');
    }

    const payload = {
      id: randomBytes(8).toString('hex'),
      from: session.slot,
      text: clean,
      sentAt: new Date().toISOString()
    };

    io.to(String(session.roomId)).emit('new-message', payload);

    ack?.({ ok: true, id: payload.id });
  });

  // SEND IMAGE
  socket.on('send-image', ({ imageData, fileName, mimeType } = {}, ack) => {
    const session = socketSessions.get(socket.id);

    if (!session || !session.connected) {
      return replyError(ack, 'You are not connected to a chat.');
    }

    const room = roomsInMemory.get(String(session.roomId));

    if (!room) {
      return replyError(ack, 'This chat is no longer active.');
    }

    const image = validateImage(imageData, mimeType);

    if (!image.ok) {
      return replyError(ack, image.error);
    }

    const safeFileName = String(fileName || 'image')
      .replace(/[^\w.\- ]/g, '')
      .slice(0, 120);

    const payload = {
      id: randomBytes(8).toString('hex'),
      from: session.slot,
      imageData,
      fileName: safeFileName || 'image',
      mimeType,
      sentAt: new Date().toISOString()
    };

    // Relay to both participants. Never save image data to database or disk.
    io.to(String(session.roomId)).emit('new-image', payload);

    ack?.({ ok: true, id: payload.id });
  });

  // TYPING INDICATOR
  socket.on('typing', ({ active } = {}) => {
    const session = socketSessions.get(socket.id);

    if (!session) return;

    socket.to(String(session.roomId)).emit('typing', {
      slot: session.slot,
      active: Boolean(active)
    });
  });

  // END CHAT
  socket.on('end-chat', async (_payload, ack) => {
    const session = socketSessions.get(socket.id);

    if (!session) {
      return replyError(ack, 'You are not in an active chat.');
    }

    try {
      await removeRoom(session.roomId, 'ended');

      ack?.({ ok: true });

    } catch (err) {
      console.error('end-chat:', err.message);
      replyError(ack, 'Could not end the chat. Please try again.');
    }
  });

  // DISCONNECT AND RECONNECTION GRACE
  socket.on('disconnect', () => {
    const session = socketSessions.get(socket.id);

    if (!session) return;

    session.connected = false;
    session.reconnecting = true;

    emitPresence(session.roomId);

    session.graceTimer = setTimeout(() => {
      const current = socketSessions.get(socket.id);

      if (!current) return;

      current.reconnecting = false;

      emitPresence(current.roomId);

    }, RECONNECT_GRACE_MS);

    session.graceTimer.unref?.();
  });
});

// CLEANUP EXPIRED ROOMS
async function cleanupExpiredRooms() {
  const [expired] = await pool.execute(
    'SELECT id FROM rooms WHERE expires_at <= UTC_TIMESTAMP(3)'
  );

  for (const row of expired) {
    await removeRoom(row.id, 'expired');
  }
}

// START SERVER
async function main() {
  await initializeDatabase();

  await pool.query(`
    CREATE TABLE IF NOT EXISTS rooms (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      code_hash CHAR(64) NOT NULL UNIQUE,
      created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      expires_at TIMESTAMP(3) NOT NULL,
      KEY idx_rooms_expires_at (expires_at)
    ) ENGINE=InnoDB
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS participants (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      room_id BIGINT UNSIGNED NOT NULL,
      slot TINYINT UNSIGNED NOT NULL,
      token_hash CHAR(64) NOT NULL UNIQUE,
      created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      UNIQUE KEY uq_participant_room_slot (room_id, slot),
      CONSTRAINT fk_participants_room FOREIGN KEY (room_id)
        REFERENCES rooms(id) ON DELETE CASCADE,
      CONSTRAINT chk_participant_slot CHECK (slot IN (1, 2))
    ) ENGINE=InnoDB
  `);

  setInterval(
    () => cleanupExpiredRooms().catch(err =>
      console.error('cleanup:', err.message)
    ),
    60_000
  ).unref();

  server.listen(PORT, () => {
    console.log(`GhostChat server listening on http://localhost:${PORT}`);
  });
}

main().catch(err => {
  console.error('Startup failed:', err);
  process.exit(1);
});

async function shutdown() {
  try {
    await pool.query('DELETE FROM rooms');
    await pool.end();
  } catch (err) {
    console.error('Shutdown error:', err.message);
  }

  server.close(() => process.exit(0));
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

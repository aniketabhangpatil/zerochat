
import { useEffect, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import {
  LockKeyhole, MessageCircle, Copy, ArrowRight, LogOut, Send,
  Users, Clock3, Sparkles, UserRoundX, Database, Zap, Trash2,
  RefreshCw, ImagePlus, X, CheckCircle2, Download
} from 'lucide-react';

const STORAGE_KEY = 'ghostchat.session.v1';
const MAX_IMAGE_SIZE = 5 * 1024 * 1024;
const socketUrl = import.meta.env.VITE_SERVER_URL || undefined;

function readSaved() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
  } catch {
    return null;
  }
}

export default function App() {
  const [screen, setScreen] = useState('home');
  const [code, setCode] = useState('');
  const [entryCode, setEntryCode] = useState('');
  const [saved, setSaved] = useState(readSaved());
  const [slot, setSlot] = useState(null);
  const [messages, setMessages] = useState([]);
  const [draft, setDraft] = useState('');
  const [presence, setPresence] = useState({ 1: 'waiting', 2: 'waiting' });
  const [typing, setTyping] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [connection, setConnection] = useState('connecting');

  const [imagePreview, setImagePreview] = useState(null);
  const [roomConnected, setRoomConnected] = useState(false);
  const [toast, setToast] = useState('');

  const socketRef = useRef(null);
  const bottomRef = useRef(null);
  const typingTimer = useRef(null);
  const toastTimer = useRef(null);
  const fileInputRef = useRef(null);

  function showToast(message) {
    setToast(message);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(''), 2000);
  }

  useEffect(() => {
    const socket = io(socketUrl, {
      autoConnect: true,
      transports: ['websocket', 'polling']
    });

    socketRef.current = socket;

    socket.on('connect', () => setConnection('connected'));
    socket.on('disconnect', () => setConnection('disconnected'));
    socket.on('connect_error', () => setConnection('disconnected'));

    socket.on('new-message', (msg) => {
      setMessages(prev =>
        prev.some(m => m.id === msg.id) ? prev : [...prev, msg]
      );
    });

    socket.on('new-image', (msg) => {
      setMessages(prev =>
        prev.some(m => m.id === msg.id) ? prev : [...prev, msg]
      );
    });

    socket.on('presence', (data) => {
      setPresence(data.participants || { 1: 'waiting', 2: 'waiting' });
    });

    socket.on('typing', (data) => {
      const currentSession = readSaved();

      if (data.slot !== Number(currentSession?.slot)) {
        setTyping(Boolean(data.active));
        clearTimeout(typingTimer.current);

        if (data.active) {
          typingTimer.current = setTimeout(() => setTyping(false), 1800);
        }
      }
    });

    socket.on('room-ended', ({ reason }) => {
      localStorage.removeItem(STORAGE_KEY);
      setSaved(null);
      setScreen('home');
      setMessages([]);
      setSlot(null);
      setImagePreview(null);
      setRoomConnected(false);
      setError(
        reason === 'expired'
          ? 'This chat expired after 24 hours.'
          : 'This chat was ended.'
      );
    });

    return () => {
      socket.disconnect();
      clearTimeout(typingTimer.current);
      clearTimeout(toastTimer.current);
    };
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, typing]);

  // Detect when both participants are online.
  useEffect(() => {
    if (
      screen === 'chat' &&
      presence[1] === 'online' &&
      presence[2] === 'online' &&
      !roomConnected
    ) {
      setRoomConnected(true);
      showToast('Successfully connected! Your private chat is ready.');
    }
  }, [presence, screen, roomConnected]);

  const emitAck = (event, payload = {}) =>
    new Promise((resolve) => {
      const socket = socketRef.current;

      if (!socket?.connected) {
        return resolve({
          ok: false,
          error: 'Server connection is unavailable. Please wait and try again.'
        });
      }

      socket.timeout(10000).emit(event, payload, (err, response) => {
        if (err) {
          resolve({
            ok: false,
            error: 'The server did not respond. Please try again.'
          });
        } else {
          resolve(response || {
            ok: false,
            error: 'Unexpected server response.'
          });
        }
      });
    });

  async function enterChat(event, payload, roomCode) {
    event?.preventDefault();
    setBusy(true);
    setError('');

    const result = await emitAck(
      event?.type === 'resume' ? 'resume-room' : payload.event,
      payload.data
    );

    setBusy(false);

    if (!result.ok) {
      setError(result.error);
      return;
    }

    const session = {
      code: roomCode,
      resumeToken: result.resumeToken || payload.data.resumeToken,
      slot: result.slot,
      createdAt: Date.now()
    };

    localStorage.setItem(STORAGE_KEY, JSON.stringify(session));

    setSaved(session);
    setCode(roomCode);
    setSlot(result.slot);
    setMessages([]);
    setImagePreview(null);
    setRoomConnected(false);
    setScreen('chat');
  }

  async function createRoom() {
    setBusy(true);
    setError('');

    const result = await emitAck('create-room');

    setBusy(false);

    if (!result.ok) {
      setError(result.error);
      return;
    }

    const session = {
      code: result.code,
      resumeToken: result.resumeToken,
      slot: result.slot,
      createdAt: Date.now()
    };

    localStorage.setItem(STORAGE_KEY, JSON.stringify(session));

    setSaved(session);
    setCode(result.code);
    setSlot(result.slot);
    setMessages([]);
    setImagePreview(null);
    setRoomConnected(false);
    setScreen('chat');
  }

  async function joinRoom(e) {
    e.preventDefault();

    const normalized = entryCode.toUpperCase().replace(/[^A-Z0-9]/g, '');

    setBusy(true);
    setError('');

    const result = await emitAck('join-room', { code: normalized });

    setBusy(false);

    if (!result.ok) {
      setError(result.error);
      return;
    }

    const session = {
      code: normalized,
      resumeToken: result.resumeToken,
      slot: result.slot,
      createdAt: Date.now()
    };

    localStorage.setItem(STORAGE_KEY, JSON.stringify(session));

    setSaved(session);
    setCode(normalized);
    setSlot(result.slot);
    setMessages([]);
    setImagePreview(null);
    setRoomConnected(false);
    setScreen('chat');
  }

  async function resumeChat() {
    if (!saved?.code || !saved?.resumeToken) return;

    setBusy(true);
    setError('');

    const result = await emitAck('resume-room', {
      code: saved.code,
      resumeToken: saved.resumeToken
    });

    setBusy(false);

    if (!result.ok) {
      localStorage.removeItem(STORAGE_KEY);
      setSaved(null);
      setError(result.error);
      return;
    }

    setSlot(result.slot);
    setCode(saved.code);
    setMessages([]);
    setImagePreview(null);
    setRoomConnected(false);
    setScreen('chat');
  }

  function sendMessage(e) {
    e.preventDefault();

    const text = draft.trim();
    const socket = socketRef.current;

    if (!socket?.connected) return;
    if (!text && !imagePreview) return;

    if (text) {
      socket.emit('send-message', { text }, (response) => {
        if (response && !response.ok) setError(response.error);
      });

      setDraft('');
      socket.emit('typing', { active: false });
    }

    if (imagePreview) {
      socket.emit('send-image', {
        imageData: imagePreview.dataUrl,
        fileName: imagePreview.fileName,
        mimeType: imagePreview.mimeType,
        size: imagePreview.size
      }, (response) => {
        if (!response?.ok) {
          setError(response?.error || 'Image could not be sent.');
        } else {
          setImagePreview(null);
          if (fileInputRef.current) fileInputRef.current.value = '';
        }
      });
    }
  }

  function handleImageSelect(e) {
    const file = e.target.files?.[0];

    if (!file) return;

    const allowedTypes = ['image/jpeg', 'image/png', 'image/webp'];

    if (!allowedTypes.includes(file.type)) {
      setError('Only JPG, PNG and WEBP images are supported.');
      e.target.value = '';
      return;
    }

    if (file.size > MAX_IMAGE_SIZE) {
      setError('Image size must be 5 MB or less.');
      e.target.value = '';
      return;
    }

    const reader = new FileReader();

    reader.onload = () => {
      setImagePreview({
        dataUrl: reader.result,
        fileName: file.name,
        mimeType: file.type,
        size: file.size
      });

      setError('');
    };

    reader.onerror = () => {
      setError('Unable to read this image. Please try again.');
    };

    reader.readAsDataURL(file);
  }

  function removeImagePreview() {
    setImagePreview(null);

    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  }

  function updateDraft(value) {
    setDraft(value);
    socketRef.current?.emit('typing', {
      active: Boolean(value.trim())
    });
  }

  async function downloadImage(msg) {
    try {
      const response = await fetch(msg.imageData);
      const blob = await response.blob();

      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');

      link.href = url;
      link.download = msg.fileName || `ghostchat-image-${Date.now()}`;

      document.body.appendChild(link);
      link.click();
      link.remove();

      setTimeout(() => URL.revokeObjectURL(url), 1000);

      showToast('Image saved successfully.');
    } catch {
      setError('Unable to save this image. Please try again.');
    }
  }

  async function endChat() {
    if (!window.confirm('End this chat for both participants? This cannot be undone.')) {
      return;
    }

    setBusy(true);

    const result = await emitAck('end-chat');

    setBusy(false);

    if (result.ok) {
      localStorage.removeItem(STORAGE_KEY);
      setSaved(null);
      setMessages([]);
      setSlot(null);
      setImagePreview(null);
      setRoomConnected(false);
      setScreen('home');
    } else {
      setError(result.error);
    }
  }

  async function copyCode() {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(code);
      } else {
        const textArea = document.createElement('textarea');
        textArea.value = code;
        textArea.style.position = 'fixed';
        textArea.style.left = '-9999px';

        document.body.appendChild(textArea);
        textArea.focus();
        textArea.select();

        const copied = document.execCommand('copy');
        document.body.removeChild(textArea);

        if (!copied) throw new Error('Copy failed');
      }

      showToast('Chat code copied successfully.');
    } catch {
      setError(`Your chat code is ${code}. Select and copy it manually.`);
    }
  }

  const statusLabel = (value) => ({
    online: 'Online',
    reconnecting: 'Reconnecting',
    offline: 'Offline',
    waiting: 'Waiting'
  }[value] || 'Offline');

  return (
    <div className="app-shell">

      {/* SUCCESS NOTIFICATION */}
      {toast && (
        <div className="toast-notification">
          <CheckCircle2 size={19} />
          <span>{toast}</span>
        </div>
      )}

      <header className="topbar">
        <a
          className="brand"
          href="#"
          onClick={e => {
            e.preventDefault();
            if (screen !== 'chat') setScreen('home');
          }}
        >
          <span className="brand-mark">
            <MessageCircle size={19} />
          </span>
          <span>Zero<span className="brand-light">Chat</span></span>
        </a>

        <div className="top-right">
          <span className={`connection-dot ${connection}`}></span>
          <span>
            {connection === 'connected' ? 'Secure connection' : 'Connecting…'}
          </span>
        </div>
      </header>

      <main>

        {screen === 'home' && (
          <section className="hero">
            <div className="eyebrow">
              <span className="eyebrow-dot"></span>
              TEMPORARY. ANONYMOUS. ONE-TO-ONE.
            </div>

            <h1>
              Private Chat Room<br />
              <span>Talk freely. Nothing stays.</span>
            </h1>

            <p className="hero-copy">
              A private space for two people. No accounts, no profiles,
              no saved messages. Just a conversation that exists in the moment.
            </p>

            <div className="action-grid">
              <button
                className="action-card primary-card"
                onClick={createRoom}
                disabled={busy || connection !== 'connected'}
              >
                <span className="action-icon">
                  <Sparkles size={21} />
                </span>
                <span className="action-title">Generate Chat Code</span>
                <span className="action-desc">
                  Create a new private room and invite one person.
                </span>
                <span className="action-arrow">
                  <ArrowRight size={18} />
                </span>
              </button>

              <form className="action-card join-card" onSubmit={joinRoom}>
                <span className="action-icon">
                  <Users size={21} />
                </span>

                <label className="action-title" htmlFor="chat-code">
                  Start Conversation
                </label>

                <span className="action-desc">
                  Have a code already? Enter it to join.
                </span>

                <input
                  id="chat-code"
                  className="code-input"
                  value={entryCode}
                  onChange={e =>
                    setEntryCode(
                      e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8)
                    )
                  }
                  placeholder="ENTER 8-CHARACTER CODE"
                  maxLength={8}
                  autoComplete="off"
                />

                <button
                  className="join-button"
                  type="submit"
                  disabled={busy || entryCode.length !== 8 || connection !== 'connected'}
                >
                  Join chat <ArrowRight size={16} />
                </button>
              </form>
            </div>

            {saved && (
              <div className="resume-panel">
                <div>
                  <strong>Previous chat found</strong>
                  <span>Reconnect to your existing conversation.</span>
                </div>

                <button onClick={resumeChat} disabled={busy}>
                  Resume chat <ArrowRight size={15} />
                </button>
              </div>
            )}

            {error && <p className="notice">{error}</p>}

            <div className="trust-row">
              <div><UserRoundX size={17} /><span>No accounts</span></div>
              <div><Database size={17} /><span>No message storage</span></div>
              <div><Clock3 size={17} /><span>24-hour room limit</span></div>
              <div><Users size={17} /><span>Two-person rooms</span></div>
              <div><Zap size={17} /><span>Real-time messaging</span></div>
              <div><Trash2 size={17} /><span>Automatic room cleanup</span></div>
              <div><LogOut size={17} /><span>End chat anytime</span></div>
              <div><RefreshCw size={17} /><span>Quick reconnection</span></div>
            </div>
          </section>
        )}

        {screen === 'chat' && (
          <section className="chat-layout">

            <div className="chat-heading">
              <div>
                <div className="eyebrow">
                  <span className="eyebrow-dot"></span>
                  PRIVATE ROOM
                </div>

                <h2>Your conversation</h2>
                <p>Only two participants can enter this room.</p>
              </div>

              <button
                className="end-button"
                onClick={endChat}
                disabled={busy}
              >
                <LogOut size={16} /> End chat
              </button>
            </div>

            {/* SHOW CODE ONLY UNTIL BOTH PARTICIPANTS CONNECT */}
            {!roomConnected && (
              <div className="room-code-panel">
                <div>
                  <span className="mini-label">YOUR CHAT CODE</span>
                  <strong>{code}</strong>
                  <small>Share this code with one person.</small>
                </div>

                <button className="copy-button" onClick={copyCode}>
                  <Copy size={16} /> Copy code
                </button>
              </div>
            )}

            {/* PARTICIPANT STATUS */}
            <div className="participants">
              {[1, 2].map(n => (
                <div
                  className={`participant participant-${presence[n]}`}
                  key={n}
                >
                  <span className={`presence-dot ${presence[n]}`}></span>
                  <span>{n === slot ? 'You' : 'Other participant'}</span>
                  <small>{statusLabel(presence[n])}</small>
                </div>
              ))}
            </div>

            {/* MESSAGES */}
            <div className="message-panel">

              {messages.length === 0 ? (
                <div className="empty-chat">
                  <div className="empty-icon">
                    <MessageCircle size={24} />
                  </div>

                  <strong>Your conversation starts here.</strong>
                  <span>Messages are real-time only and are not saved.</span>
                </div>
              ) : (
                messages.map(msg => (
                  <div
                    className={`message-row ${msg.from === slot ? 'mine' : 'theirs'}`}
                    key={msg.id}
                  >
                    <div className="bubble">

                      {msg.imageData && (
                        <div className="chat-image-container">

                          <a
                            className="chat-image-link"
                            href={msg.imageData}
                            target="_blank"
                            rel="noreferrer"
                          >
                            <img
                              className="chat-image"
                              src={msg.imageData}
                              alt={msg.fileName || 'Shared image'}
                              loading="lazy"
                            />
                          </a>

                          <button
                            type="button"
                            className="download-image-button"
                            onClick={() => downloadImage(msg)}
                            title="Save image"
                            aria-label="Save shared image"
                          >
                            <Download size={16} />
                            <span>Save image</span>
                          </button>

                        </div>
                      )}

                      {msg.text && <div className="message-text">{msg.text}</div>}

                      <time>
                        {new Date(msg.sentAt).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit'
                        })}
                      </time>
                    </div>
                  </div>
                ))
              )}

              {typing && (
                <div className="typing-indicator">
                  <span></span><span></span><span></span> typing
                </div>
              )}

              <div ref={bottomRef} />
            </div>

            {/* IMAGE PREVIEW */}
            {imagePreview && (
              <div className="image-preview">
                <img src={imagePreview.dataUrl} alt="Image preview" />

                <div className="image-preview-info">
                  <strong>{imagePreview.fileName}</strong>
                  <small>
                    {(imagePreview.size / (1024 * 1024)).toFixed(2)} MB
                  </small>
                </div>

                <button
                  type="button"
                  className="remove-image"
                  onClick={removeImagePreview}
                  aria-label="Remove image"
                >
                  <X size={17} />
                </button>
              </div>
            )}

            {/* MESSAGE COMPOSER */}
            <form className="composer" onSubmit={sendMessage}>

              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                hidden
                onChange={handleImageSelect}
              />

              <button
                type="button"
                className="image-upload-button"
                onClick={() => fileInputRef.current?.click()}
                disabled={connection !== 'connected'}
                aria-label="Upload image"
                title="Upload image"
              >
                <ImagePlus size={19} />
              </button>

              <input
                value={draft}
                onChange={e => updateDraft(e.target.value)}
                placeholder="Write a message…"
                maxLength={2000}
                autoComplete="off"
              />

              <button
                type="submit"
                disabled={
                  (!draft.trim() && !imagePreview) ||
                  connection !== 'connected'
                }
                aria-label="Send message"
              >
                <Send size={18} />
              </button>
            </form>

            {error && <p className="notice">{error}</p>}

            <p className="privacy-note">
              <LockKeyhole size={13} />
              Messages and images are held temporarily in server memory only.
              Offline messages are not delivered later.
            </p>

          </section>
        )}

      </main>

      <footer>
        <span className="footer-brand">ZeroChat</span>
        <span>Designed and Developed By AKcess.Logic</span>
      </footer>
    </div>
  );
}

# GhostChat — anonymous, temporary 1-to-1 chat

A ready-to-run React + Vite, Node.js + Express + Socket.IO and MySQL project.

## What it does
- No accounts, names, email addresses or phone numbers.
- Exactly two participants per room.
- Two starting actions: **Generate Chat Code** and **Start Conversation**.
- Text-only, real-time messaging. Messages exist only in server memory and are never written to MySQL or disk.
- Each room expires after 24 hours.
- A private resume token lets each participant reconnect to the same room. The token is kept in that browser's `localStorage`; do not share it.
- Presence states: Online, Reconnecting (first 30 seconds after disconnect), Offline.
- Offline messages are not queued or delivered later.
- **End chat** destroys the room for both participants. A new conversation always requires a fresh code / join procedure.
- On every backend process start, all previous room metadata is deleted from MySQL.

## Requirements
- Node.js 20+ (Node 22 LTS recommended)
- MySQL 8+
- npm

## 1. Create the database
Open MySQL Workbench and run:

```sql
CREATE DATABASE ghostchat CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
```

Then run the contents of `server/schema.sql` in that database.

## 2. Configure the backend
Copy `server/.env.example` to `server/.env` and fill in your MySQL details.

Example:
```env
PORT=5000
CLIENT_ORIGIN=http://localhost:5173
DB_HOST=localhost
DB_PORT=3306
DB_USER=root
DB_PASSWORD=your_mysql_password
DB_NAME=ghostchat
ROOM_TTL_HOURS=24
RECONNECT_GRACE_SECONDS=30
```

## 3. Install dependencies
From the project root:

```bash
npm run install:all
```

## 4. Run locally
Open two PowerShell terminals in the project folder.

Terminal 1:
```bash
npm run dev:server
```

Terminal 2:
```bash
npm run dev:client
```

Open http://localhost:5173 in two separate browser profiles/devices to test a conversation.

## Windows quick start
You can also double-click `START-WINDOWS.bat` after completing database setup and `.env` configuration. It installs dependencies if needed and starts both apps in separate windows.

## Production
Build the frontend with `npm run build`. Run the backend with `npm start`. Serve the generated `client/dist` folder through a static host or configure your reverse proxy to serve it. The frontend uses `/socket.io` and `/api/health`; set `VITE_SERVER_URL` only when the frontend and backend are on different origins. For production, use HTTPS/WSS and set `CLIENT_ORIGIN` to the exact frontend origin.

## Privacy and important behavior
- MySQL stores only room metadata and salted/hashed access credentials. It does not contain message text.
- Message text is held in server RAM only while the room is active. It is lost if the server restarts.
- The server clears all room and participant rows on startup, as requested.
- A room is also removed on explicit **End chat** or when its 24-hour expiry is reached.
- A participant who disconnects is shown as Reconnecting for 30 seconds, then Offline. They may still resume with their private token while the room exists. Messages sent while they are offline are not queued.
- This is a starter project, not an end-to-end encrypted messenger. Use HTTPS in deployment and do not treat it as suitable for highly sensitive communications.

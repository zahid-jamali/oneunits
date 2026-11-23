# oneUnits — Secret Communication App PRD

## Overview
A stealth messaging application disguised as a simple paint app. On the surface, it's a basic drawing tool. With a secret gesture, it reveals a fully-featured encrypted chat application using Zinprex as BaaS (Backend-as-a-Service).

## Core Concept
- **Public Face**: Simple paint app (canvas, brush, colors, eraser, save to gallery)
- **Secret Mode**: Triggered by **triple-tap top-right corner** → reveals login/signup → full chat app
- **Target Use Case**: Private communication (user + girlfriend) with plausible deniability

---

## Tech Stack

| Layer | Technology |
|-------|------------|
| Frontend | React 18 + JavaScript (no TypeScript) |
| Styling | Tailwind CSS (mobile-first) |
| State | React Context + Hooks |
| Data Fetching | Native `fetch` (no Axios) |
| Offline/Storage | IndexedDB (via `idb` library) |
| PWA | Service Worker (Workbox), Web App Manifest |
| Backend | Zinprex (PostgreSQL + Auth + Realtime + S3 Storage) |
| Build | Vite |

---

## Zinprex Integration

### Authentication (BaaS Auth)
- `POST /v1/databases/:dbId/auth/signup` — Register with email/password + metadata
- `POST /v1/databases/:dbId/auth/login` — Login → returns JWT accessToken (1hr) + refreshToken
- `POST /v1/databases/:dbId/auth/verify-otp` — Email OTP verification
- Tokens stored in IndexedDB, auto-refresh on expiry

### Database (REST API)
- Base: `https://api.zinprex.com/v1/databases/:dbId/`
- Tables needed:
  - `users` (extends auth users) — profile pic, bio, settings
  - `contacts` — user_id, contact_user_id, created_at (for "saved chats" list)
  - `messages` — id, sender_id, recipient_id, content, type (text/image), media_url, created_at, read_at, deleted_for_sender, deleted_for_recipient
  - `blocks` — blocker_id, blocked_id, created_at

### Realtime (WebSocket)
- `wss://api.zinprex.com/realtime?apiKey=...`
- Subscribe: `{"action":"subscribe","channel":"user:{userId}"}` for personal messages
- Subscribe: `{"action":"subscribe","channel":"chat:{userId1}:{userId2}"}` for chat room
- Publish via REST: `POST /realtime/broadcast` with `{channel, event, payload}`

### Storage (S3-compatible / Cloudflare R2)
- `POST /projects/:projectId/storage/buckets/:bucketId/objects/presigned-upload`
- Body: `{filePath, contentType, expiresInSeconds: 300}`
- Response: `uploadUrl` (PUT directly), `publicUrl` (CDN access)
- Private bucket for chat images

---

## Features

### 1. Paint App (Public Face)
- Full-screen canvas
- Tools: Brush (size/opacity), Color picker, Eraser, Clear canvas
- Save to device gallery (download as PNG)
- Touch/mouse support
- **Secret trigger**: Triple-tap top-right 50x50px area within 1 second

### 2. Auth Flow
- Login page (email, password, "Forgot password?" link)
- Signup page (email, password, display name)
- Forgot password → sends reset OTP to email
- OTP verification page
- JWT tokens stored securely in IndexedDB
- Auto-login on app launch if valid token exists
- Logout clears all local data

### 3. Chat List (Post-Login)
- Shows "saved contacts" — users you've messaged (WhatsApp-style)
- Search bar at top: search by email to find any user
- Tap search result → opens DM immediately (no friend request)
- Contact list sorted by last message time
- Swipe actions: Delete chat, Block user, Clear messages

### 4. Chat Screen
- Messages: text + images
- Real-time delivery via WebSocket
- Optimistic UI (show sent immediately, confirm on ack)
- Read receipts (single tick = sent, double = delivered, blue = read)
- Image upload: select from gallery/camera → upload to R2 → send message with media_url
- Long-press message: Delete for me / Delete for everyone / Reply
- Pull-to-refresh for older messages (pagination)

### 5. Profile Management
- Edit display name, bio
- Upload/change profile picture (R2 storage)
- View own QR code / share link (optional)
- Settings: notifications, theme, privacy

### 6. Block/Delete/Clear
- **Block**: Prevents messages both ways, removes from contact list
- **Delete chat for me**: Soft delete (hidden from list, recoverable)
- **Delete chat for everyone**: Hard delete (messages marked deleted_for_both)
- **Clear messages**: Keeps chat in list, removes all messages locally + server

---

## Database Schema (Zinprex Tables)

```sql
-- users (extends auth.users via FK)
CREATE TABLE profiles (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id),
  display_name TEXT,
  bio TEXT,
  avatar_url TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- contacts (who you've chatted with)
CREATE TABLE contacts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES auth.users(id),
  contact_user_id UUID REFERENCES auth.users(id),
  last_message_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(user_id, contact_user_id)
);

-- messages
CREATE TABLE messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sender_id UUID REFERENCES auth.users(id),
  recipient_id UUID REFERENCES auth.users(id),
  content TEXT,
  type TEXT CHECK (type IN ('text', 'image')),
  media_url TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  read_at TIMESTAMPTZ,
  deleted_for_sender BOOLEAN DEFAULT FALSE,
  deleted_for_recipient BOOLEAN DEFAULT FALSE
);

-- blocks
CREATE TABLE blocks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  blocker_id UUID REFERENCES auth.users(id),
  blocked_id UUID REFERENCES auth.users(id),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(blocker_id, blocked_id)
);
```

---

## IndexedDB Schema (Local-First)

```javascript
// Stores
const stores = {
  // Auth tokens
  auth: { keyPath: 'id', autoIncrement: false }, // {id: 'current', accessToken, refreshToken, expiresAt, user}
  
  // Cached user profiles
  profiles: { keyPath: 'userId' }, // {userId, displayName, bio, avatarUrl, updatedAt}
  
  // Contacts list (for offline chat list)
  contacts: { keyPath: 'contactUserId', indexes: ['lastMessageAt'] },
  
  // Messages (per chat)
  messages: { keyPath: 'id', indexes: ['chatKey', 'createdAt'] }, // {id, chatKey, senderId, recipientId, content, type, mediaUrl, createdAt, readAt, status}
  
  // Pending outgoing messages (for offline send)
  outbox: { keyPath: 'id', indexes: ['chatKey'] }, // {id, chatKey, content, type, mediaBlob, createdAt, retries}
  
  // Paint app drawings
  drawings: { keyPath: 'id', autoIncrement: true }, // {id, imageData, createdAt, synced}
  
  // App state
  settings: { keyPath: 'key' } // {key: 'theme', value: 'dark'}, {key: 'notifications', value: true}
};
```

---

## PWA Requirements

- **Manifest**: name="oneUnits", short_name="Paint", icons, display="standalone", theme_color="#1a1a2e"
- **Service Worker**: 
  - Cache-first for static assets (HTML, JS, CSS, images)
  - Network-first for API calls (with offline queue)
  - Background sync for outbox messages
  - Install prompt handling
- **Offline**: Full read access to chats, compose messages queued, paint app works fully offline

---

## UI/UX Specifications

### Color Scheme (Dark default, paint-appropriate)
- Background: `#0f0f1a` (near black)
- Surface: `#1a1a2e`
- Primary: `#00d4aa` (teal - paint accent)
- Secondary: `#ff6b6b` (coral - destructive actions)
- Text: `#ffffff` / `#a0a0b0` (muted)
- Canvas: `#ffffff` (white canvas)

### Mobile-First Breakpoints
- Base: 320px+
- sm: 640px+ (tablet)
- md: 768px+ (desktop)

### Key Screens
1. **Paint Canvas** — Full screen, toolbar bottom (brush, color, eraser, clear, save, layers toggle)
2. **Login** — Centered card, email/password, links to signup/forgot
3. **Signup** — Email, password, display name
4. **Forgot Password** — Email input, sends OTP
5. **OTP Verify** — 6-digit input
6. **Chat List** — Search bar, contact list, FAB for new chat (search)
7. **Chat Screen** — Messages, bottom input bar (text, attach image, send)
8. **Profile** — Avatar, name, bio, edit button
9. **Settings** — Theme, notifications, privacy, logout

---

## Security Considerations

- API key in `.env` (VITE_ZINPREX_API_KEY) — only for server-to-server ops
- User JWT tokens in IndexedDB (not localStorage)
- All API calls include `Authorization: Bearer <accessToken>`
- Images uploaded to private R2 bucket via pre-signed URLs
- Block list enforced on server (RLS policies recommended)
- No sensitive data in paint app mode

---

## Environment Variables

```env
VITE_ZINPREX_API_KEY=zx_live_...
VITE_ZINPREX_DATABASE_ID=db_...
VITE_ZINPREX_PROJECT_ID=proj_...
VITE_ZINPREX_STORAGE_BUCKET_ID=bucket_...
VITE_ZINPREX_BASE_URL=https://api.zinprex.com/v1
VITE_ZINPREX_WS_URL=wss://api.zinprex.com/realtime
```

---

## Development Phases

### Phase 1: Foundation
- [ ] Vite + React + Tailwind setup
- [ ] PWA manifest + Service Worker (Workbox)
- [ ] IndexedDB wrapper (idb)
- [ ] Zinprex API client (fetch wrapper with auth)
- [ ] Auth context + hooks
- [ ] Routing (React Router)

### Phase 2: Paint App (Public Face)
- [ ] Canvas component with touch/mouse
- [ ] Toolbar: brush, color picker, eraser, clear, save
- [ ] Triple-tap secret trigger
- [ ] Save to gallery (download PNG)
- [ ] IndexedDB for drawings

### Phase 3: Auth Flow
- [ ] Login/Signup/Forgot/OTP pages
- [ ] Token storage + auto-refresh
- [ ] Protected routes
- [ ] Logout + data clear

### Phase 4: Chat Core
- [ ] Chat list with search
- [ ] User search by email
- [ ] Contact creation on first message
- [ ] Chat screen with messages
- [ ] Real-time WebSocket integration
- [ ] Optimistic UI + outbox

### Phase 5: Media & Advanced
- [ ] Image upload to R2 (pre-signed URLs)
- [ ] Image messages in chat
- [ ] Profile management
- [ ] Block/Delete/Clear chat
- [ ] Read receipts

### Phase 6: Polish
- [ ] Animations/transitions
- [ ] Offline indicator
- [ ] Install prompt
- [ ] Error boundaries
- [ ] Testing on mobile

---

## Success Criteria

1. App installs as PWA on iOS/Android
2. Paint mode is convincing — no hint of chat functionality
3. Secret gesture reliably triggers auth flow
4. Chat works in real-time (WebSocket)
5. Images upload/display correctly
6. Offline: read chats, compose queued, sync on reconnect
7. Block/Delete/Clear work as specified
8. No console errors, smooth 60fps animations

---

## Notes for Developer

- Use `idb` library for IndexedDB (cleaner API)
- Workbox `generateSW` for service worker
- React Router v6 for routing
- Custom hooks for: `useAuth`, `useWebSocket`, `useIndexedDB`, `usePaintCanvas`
- Keep components small, compose via context
- Mobile-first CSS: base styles for mobile, `@media (min-width: 640px)` for tablet+
- All user-facing text in English (can add i18n later)
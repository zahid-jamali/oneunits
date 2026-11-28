# oneUnits — Secret Communication App

A stealth messaging application disguised as a simple paint app. Built with React, Tailwind CSS, IndexedDB, and Zinprex BaaS.

## Features

### 🎨 Paint App (Public Face)
- Full-screen canvas with brush, eraser, color picker
- Adjustable brush size
- Save drawings to gallery / download as PNG
- **Secret Entry**: Triple-tap top-right corner (50×50px area) within 1 second

### 🔐 Authentication
- Email/password signup & login
- OTP email verification
- Forgot/reset password flow
- JWT tokens with auto-refresh (stored in IndexedDB)

### 💬 Chat (Secret Mode)
- Search users by email — no friend requests needed
- Real-time messaging via WebSocket
- Text + image messages
- Read receipts (sent ✓ / delivered ✓✓ / read ✓✓ blue)
- WhatsApp-style chat list with last message preview
- Swipe actions: Clear / Delete / Block
- Optimistic UI with offline queue (IndexedDB outbox)

### 👤 Profile Management
- Display name, bio, profile picture
- Image upload to Zinprex R2 storage (pre-signed URLs)

### 🛡 Privacy & Security
- Block users (prevents messaging both ways)
- Delete chat for me / for everyone
- Clear chat history
- All data encrypted in transit (HTTPS/WSS)

### 📱 PWA Features
- Installable on iOS/Android
- Offline-first with IndexedDB
- Service Worker for caching
- Background sync for messages
- Native app experience (standalone display)

## Tech Stack

| Layer | Technology |
|-------|------------|
| Frontend | React 18 + JavaScript |
| Styling | Tailwind CSS (mobile-first, dark theme) |
| Routing | React Router v6 |
| State | React Context + Hooks |
| Data Fetching | Native `fetch` |
| Offline Storage | IndexedDB (via `idb` library) |
| PWA | Vite PWA Plugin + Workbox |
| Backend | Zinprex (PostgreSQL + Auth + Realtime + S3) |

## Getting Started

### Prerequisites
- Node.js 18+
- Zinprex account ([app.zinprex.com](https://app.zinprex.com))

### Setup

1. **Install dependencies**
   ```bash
   npm install
   ```

2. **Configure environment**
   ```bash
   cp .env.example .env
   ```
   Edit `.env` with your Zinprex credentials:
   ```env
   VITE_ZINPREX_API_KEY=zx_live_your_key
   VITE_ZINPREX_DATABASE_ID=db_your_id
   VITE_ZINPREX_PROJECT_ID=proj_your_id
   VITE_ZINPREX_STORAGE_BUCKET_ID=bucket_your_id
   ```

3. **Generate PWA icons**
   ```bash
   node generate-icons.js
   # Then open public/icons/generate.html in browser and download all PNGs
   ```

4. **Start development server**
   ```bash
   npm run dev
   ```

5. **Build for production**
   ```bash
   npm run build
   ```

### Zinprex Database Setup

Create these tables in your Zinprex database:

```sql
-- Profiles (extends auth.users)
CREATE TABLE profiles (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id),
  display_name TEXT,
  bio TEXT,
  avatar_url TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Contacts (saved chats)
CREATE TABLE contacts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES auth.users(id),
  contact_user_id UUID REFERENCES auth.users(id),
  last_message_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(user_id, contact_user_id)
);

-- Messages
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

-- Blocks
CREATE TABLE blocks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  blocker_id UUID REFERENCES auth.users(id),
  blocked_id UUID REFERENCES auth.users(id),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(blocker_id, blocked_id)
);

-- Enable Row Level Security (recommended)
ALTER TABLE profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE blocks ENABLE ROW LEVEL SECURITY;

-- Policies (example - users can only access their own data)
CREATE POLICY "Users can view own profile" ON profiles
  FOR SELECT USING (auth.uid() = user_id);

CREATE POLICY "Users can update own profile" ON profiles
  FOR UPDATE USING (auth.uid() = user_id);

-- Similar policies for contacts, messages, blocks...
```

### Storage Bucket Setup

1. Create a private bucket in Zinprex Storage
2. Set bucket ID in `.env` as `VITE_ZINPREX_STORAGE_BUCKET_ID`
3. Configure CORS if needed for direct browser uploads

## Project Structure

```
src/
├── components/         # Reusable UI components
│   └── SecretEntry.jsx
├── context/           # React Context providers
│   ├── AuthContext.jsx   # Authentication state & actions
│   ├── PaintContext.jsx  # Paint app state & canvas logic
│   └── ChatContext.jsx   # Chat state, WebSocket, messages
├── pages/             # Page components
│   ├── PaintApp.jsx      # Main paint canvas (public face)
│   ├── Login.jsx         # Login page
│   ├── Signup.jsx        # Signup page
│   ├── ForgotPassword.jsx
│   ├── OTPVerify.jsx     # OTP verification
│   ├── ChatList.jsx      # WhatsApp-style chat list
│   ├── ChatScreen.jsx    # Individual chat with messages
│   ├── Profile.jsx       # Profile management
│   └── Settings.jsx      # App settings
├── services/          # External services
│   ├── api.js            # Zinprex REST API client
│   └── db.js             # IndexedDB wrapper (idb)
├── App.jsx            # Root component with routing
├── main.jsx           # Entry point
└── index.css          # Tailwind + custom styles
```

## Secret Gesture

**Triple-tap the top-right 50×50px corner of the paint canvas within 1 second** to reveal the secret login.

This area is invisible in the UI — only someone who knows the gesture can find it.

## PWA Installation

1. Open the app in Chrome/Edge (Android) or Safari (iOS)
2. Tap "Install" or "Add to Home Screen"
3. App runs in standalone mode (no browser UI)

## Offline Support

- All chats cached in IndexedDB
- Messages composed offline queued in outbox
- Auto-sync when connection restored
- Paint app works fully offline

## Scripts

```bash
npm run dev      # Start dev server
npm run build    # Production build
npm run preview  # Preview production build
npm run lint     # Run ESLint
npm run db:migrate  # Dry-run / apply db/migrations (needs ZINPREX_SCHEMA_KEY)
```

## License

MIT — Built for private use.
## Backend setup (required once)

The chat needs four tables in your Zinprex database: `profiles`, `contacts`, `messages`, `blocks`.
The API key cannot create tables, so create them in the Zinprex console: open the SQL editor
(or Table Designer) and run [`db/schema.sql`](db/schema.sql).

Notes:
- Realtime: `src/services/realtime.js` connects to `wss://api.zinprex.com/v1/databases/<db>/realtime`
  (no key in the URL), authenticates with the signed-in user's access token, then subscribes to its own
  `user:<id>` channel. Notifications carry only `{ messageId }`; the recipient fetches and verifies the row.
  Polling (3 s in a chat, 10 s for the list) stays on as a fallback and slows to 15 s while realtime is up.
- Images use the storage bucket's `publicUrl`; make the bucket public or images in chat won't display.

## API key and sessions

- The frontend key comes from `VITE_ZINPREX_API_KEY` and ships in the bundle, so anyone can read it.
  Create it with ONLY the `data:read` and `data:write` scopes (never `databases:connect` or `schema:write`).
  If uploads fail with an insufficient-scope error, add the storage scope Zinprex names in that error.
- After login the access token is kept in memory only; the refresh token is stored in IndexedDB and wiped on
  logout. Neither the key nor tokens are ever logged.
- Because the key is public, every message is signed by its sender (ECDSA P-256 over ciphertext, ids and
  timestamp). Rows that fail verification are dropped silently. Profile, contact and block rows and realtime
  events are validated as untrusted input and only rendered as text.

## Database migrations

Schema changes live in `db/migrations/NNNN_name.sql` (no BEGIN/COMMIT, DO blocks, GRANT or SET) and are applied
through the Zinprex migrations API with a separate `schema:write` key that is never bundled:

```bash
echo "ZINPREX_SCHEMA_KEY=zx_live_..." > .env.migrate   # gitignored
npm run db:migrate                # dry run (?dryRun=true) for every pending file
npm run db:migrate -- --apply     # dry run, then apply in order
```

`0003_message_signatures.sql` must be applied before deploying this version: it adds
`profiles.sign_public_key`, `profiles.enc_sign_private_key` and `messages.signature`.

## Update: end-to-end encryption (run once)

Run [`db/migrations/002_e2ee.sql`](db/migrations/002_e2ee.sql) in the Zinprex console SQL editor.
It adds `public_key`, `enc_private_key`, `key_salt` to `profiles`.

How chat privacy works:
- Messages, chat-list previews and photos are encrypted on the phone (ECDH P-256 + AES-256-GCM)
  before they reach Zinprex. The database only holds ciphertext like `e1:IY5w...`.
- Each user's private key is stored on the server encrypted with their password
  (PBKDF2-SHA256, 600k rounds), so signing in on a new phone still works.
- Resetting a password creates a new key; older messages can no longer be decrypted.
- "Verify encryption" in a chat shows a safety number; compare it with your partner once.
  If their key ever changes, the app blocks sending until you trust the new key.
- Still visible to anyone holding the API key: who talks to whom and when, profile names/emails/avatars.
  They could also delete rows. Keep the app private and rotate the key if it leaks.

Regenerate icons from `logo.jpg` with `node scripts/generate-icons.mjs`.

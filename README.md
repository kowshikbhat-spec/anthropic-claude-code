# Sheets Task Tracker — Setup Guide

A Progressive Web App (PWA) that connects to your Google Sheets to:
- 📊 **Dashboard** — KPI cards (total clients, tasks, pending, overdue, completed)
- 👥 **Clients** — searchable client list with full detail view
- ➕ **Add Task** — manually add tasks directly into your sheet
- ⚙️ **Settings** — change sheet connection at any time

Works on iPhone (add to Home Screen), Android, and desktop browsers.

---

## Step 1 — Create a Google Cloud Project

1. Go to [console.cloud.google.com](https://console.cloud.google.com)
2. Click **Select a project** → **New Project**
3. Name it `SheetTracker` (or anything you like) → **Create**

---

## Step 2 — Enable Google Sheets API

1. In your project, go to **APIs & Services → Library**
2. Search for **Google Sheets API**
3. Click it → **Enable**

---

## Step 3 — Create OAuth 2.0 Credentials

1. Go to **APIs & Services → Credentials**
2. Click **+ Create Credentials → OAuth client ID**
3. If prompted, configure the **OAuth consent screen** first:
   - User Type: **External**
   - App name: `Sheet Tracker`
   - Add your email as both developer and test user
   - Scopes: add `https://www.googleapis.com/auth/spreadsheets`
4. Back in **Create OAuth client ID**:
   - Application type: **Web application**
   - Name: `Sheet Tracker Web`
   - **Authorised JavaScript origins**: add the URL where you host the app
     - For local testing: `http://localhost:3000`
     - For GitHub Pages: `https://YOUR-USERNAME.github.io`
     - For a custom domain: `https://yourdomain.com`
5. Click **Create** — copy the **Client ID** (looks like `1234567890-abc...apps.googleusercontent.com`)

---

## Step 4 — Add Your Client ID to the App

Open `app.js` and replace the empty string on line 17:

```js
const GOOGLE_CLIENT_ID = 'YOUR_CLIENT_ID_HERE.apps.googleusercontent.com';
```

---

## Step 5 — Host the App

### Option A: GitHub Pages (free, easiest)

1. Push this repo to GitHub
2. Go to repo **Settings → Pages**
3. Source: **Deploy from branch** → `main` → `/ (root)` → **Save**
4. Your app will be live at `https://YOUR-USERNAME.github.io/REPO-NAME/`
5. Add that URL to your OAuth **Authorised JavaScript origins**

### Option B: Run locally

```bash
# Python (built-in)
python3 -m http.server 3000

# Node.js (if installed)
npx serve .
```
Then open `http://localhost:3000`

---

## Step 6 — Connect Your Sheet

1. Open the app and click **Sign in with Google**
2. On the setup screen, enter your **Spreadsheet ID**
   - Found in the sheet URL: `docs.google.com/spreadsheets/d/`**`THIS_PART`**`/edit`
3. Enter your sheet tab names (default: `Clients` and `Tasks`)
4. Click **Connect & Load Data**

The app **auto-detects your column headers** — no manual mapping needed.

---

## Google Sheet Structure

The app auto-detects columns by name. Supported column names:

### Clients Sheet
| Field | Recognised column names |
|-------|------------------------|
| Name | `Name`, `Client Name`, `Full Name`, `Client` |
| Email | `Email`, `E-mail`, `Email Address` |
| Phone | `Phone`, `Mobile`, `Phone Number`, `Tel` |
| Company | `Company`, `Organisation`, `Business` |
| Status | `Status`, `Client Status`, `Account Status` |
| Notes | `Notes`, `Comments`, `Remarks` |

### Tasks Sheet
| Field | Recognised column names |
|-------|------------------------|
| Task | `Task`, `Task Name`, `Title`, `Description`, `Subject` |
| Client | `Client`, `Client Name`, `Customer`, `Account` |
| Due Date | `Due Date`, `Due`, `Deadline`, `Date`, `End Date` |
| Priority | `Priority`, `Urgency`, `Importance` |
| Status | `Status`, `Task Status`, `State`, `Progress` |
| Assigned To | `Assigned To`, `Assigned`, `Owner`, `Responsible` |
| Notes | `Notes`, `Comments`, `Details` |

> **Tip:** Column names are case-insensitive. Extra columns are shown in the client detail view automatically.

---

## Add to iPhone Home Screen

1. Open the app in **Safari** on iPhone
2. Tap the **Share** button (box with arrow)
3. Scroll down → **Add to Home Screen**
4. Tap **Add**

The app will open fullscreen like a native app.

---

## Troubleshooting

| Problem | Fix |
|---------|-----|
| "Sign-in failed" | Check your Client ID is correct and your domain is in Authorised origins |
| "Error loading data: 403" | Share your sheet: Sheet menu → Share → change to "Anyone with the link can view" |
| "Error loading data: 404" | Check your Spreadsheet ID and sheet tab names in Settings |
| Columns not detected | Go to Settings → Auto-detected Columns to see which were found. Rename your headers to match the table above. |
| Tasks not writing | Make sure the OAuth consent screen includes the `spreadsheets` scope (not just `spreadsheets.readonly`) |

---

## Security & Privacy

- Your data **never leaves your Google account** — the app talks directly to Google Sheets API
- The OAuth token is stored only in memory (cleared on page reload)
- Your Spreadsheet ID is stored in `localStorage` (your browser only)
- No server, no database, no third parties

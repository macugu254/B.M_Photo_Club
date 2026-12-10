# BM Photo Club: setup guide

Every photo has a line on its back: from a song, a movie or a person.

This guide takes you from these files to a live website. You don't need to write any code. Plan on **about 45 minutes** the first time.

**What you'll use (all free):**

| Service | What it does |
|---|---|
| **Supabase** | Stores the photos, the notes and who's signed in |
| **Google Cloud** | Lets people sign in with their Google account |
| **GitHub** | Holds the website files |
| **Render** | Puts the website online |

---

## What's in this folder

| File | What it is |
|---|---|
| `index.html` | The page |
| `css/style.css` | The look |
| `js/app.js` | How the page behaves |
| `js/data-supabase.js` | Everything that talks to Supabase. **This is the only file you replace when you move to Firebase later.** |
| `config.js` | Your Supabase address and public key (you fill this in during step 4) |
| `supabase/schema.sql` | Sets up the database, its security rules and photo storage |
| `images/` | Your logo and browser icons |

---

## Step 1: Create the Supabase project

1. Go to **supabase.com** and sign up (signing in with GitHub is quickest).
2. Click **New project**.
   - **Name:** `bm-photo-club` (a new project, separate from the chess gallery)
   - **Database password:** click *Generate* and save it somewhere safe. The website doesn't need it.
   - **Region:** pick the one closest to most of your members. For East Africa, **Frankfurt** or **Mumbai** are usually fastest.
3. Click **Create new project** and wait a minute or two.

## Step 2: Set up the database

1. In your project, open **SQL Editor** (left menu) → **New query**.
2. Open `supabase/schema.sql` from this folder, copy **everything**, and paste it in.
3. Click **Run**. You should see *Success. No rows returned.*

This creates the photo and note tables, the security rules (who can add, change or remove what), the photo storage, and daily limits of 20 photos and 100 notes per person.

## Step 3: Set the removal password

Removing a photo needs a password, and the database checks it, so it can't be got around from the page.

1. In **SQL Editor**, start another **New query**.
2. Paste this, replacing `your-password-here` with your password (choose a new one):

   ```sql
   insert into public.app_settings (key, value)
   values ('remove_password', extensions.crypt('your-password-here', extensions.gen_salt('bf')))
   on conflict (key) do update set value = excluded.value;
   ```

3. Click **Run**.

The password is saved only in scrambled form. **Don't put it in any file you upload to GitHub.** To change it later, run the same lines with a new password.

> A longer password is safer than a single dictionary word. Something like a few unrelated words and a number is much harder to guess.

## Step 4: Connect the website to Supabase

1. In Supabase, open **Project Settings** (the gear icon) → **Data API**. Copy the **Project URL** (it looks like `https://abcdxyz.supabase.co`).
2. Open **Project Settings** → **API Keys**. Copy the **Publishable key** (it starts with `sb_publishable_`).
   - If you only see "anon public" under *Legacy API keys*, that works too.
   - ⚠️ **Never** use the **secret** or **service_role** key. It would give every visitor full control of your database. The page refuses to run with one.
3. Open `config.js` in a text editor (Notepad works) and replace the two placeholder values:

   ```js
   export const SUPABASE_URL = "https://abcdxyz.supabase.co";
   export const SUPABASE_ANON_KEY = "sb_publishable_...";
   ```

4. Save the file.

## Step 5: Put the files on GitHub

1. Go to **github.com**, sign in, click **+** (top right) → **New repository**.
   - **Name:** `bm-photo-club`
   - **Public** is fine. Nothing secret is in these files.
   - Click **Create repository**.
2. On the next page, click **uploading an existing file**.
3. Drag in **everything in this folder**, keeping the folders (`css`, `js`, `supabase`, `images`) as they are.
4. Click **Commit changes**.

## Step 6: Put the site online with Render

1. Go to **render.com** and sign in.
2. Click **New** → **Static Site**.
3. Connect your GitHub account if asked, then pick the `bm-photo-club` repository.
4. Fill in:
   - **Name:** `bm-photo-club` (this becomes `bm-photo-club.onrender.com`; if it's taken, Render suggests another)
   - **Branch:** `main`
   - **Build Command:** leave empty
   - **Publish Directory:** `.` (a single full stop)
5. Click **Create Static Site** and wait for *Live*.
6. **Copy your site's address** (for example `https://bm-photo-club.onrender.com`). You need it in the next two steps.

A static site on Render doesn't fall asleep, so the page opens quickly even after quiet days.

## Step 7: Turn on Google sign-in

This step has two halves. Google issues a "client ID", and Supabase uses it.

### 7a. In Google Cloud

1. Go to **console.cloud.google.com** and sign in with your Google account.
2. At the top, click the project picker → **New project**. Name it `BM Photo Club` → **Create**, then make sure it's selected.
3. Search for **Google Auth Platform** (or go to *APIs & Services → OAuth consent screen*) and click **Get started**.
   - **App name:** `BM Photo Club`
   - **Support email:** your email
   - **Audience:** **External**
   - **Contact email:** your email
   - Agree, then **Create**.
4. Go to **Clients** → **Create client**.
   - **Application type:** **Web application**
   - **Name:** `BM Photo Club`
   - **Authorized JavaScript origins:** add your Render address, e.g. `https://bm-photo-club.onrender.com`
   - **Authorized redirect URIs:** add your Supabase callback address:
     `https://YOUR-PROJECT-ID.supabase.co/auth/v1/callback`
     (Your project ID is the part before `.supabase.co` in your Project URL from step 4.)
   - Click **Create**.
5. Copy the **Client ID** and **Client secret** that appear.
6. Go to **Audience** and click **Publish app**, so anyone with a Google account can sign in, not just test users.

### 7b. In Supabase

1. Open **Authentication** → **Sign In / Providers** → **Google**.
2. Turn it **on**, paste the **Client ID** and **Client secret**, and click **Save**.
3. Open **Authentication** → **URL Configuration**:
   - **Site URL:** your Render address, e.g. `https://bm-photo-club.onrender.com`
   - **Redirect URLs:** click *Add URL* and add the same address.
   - Click **Save**.

## Step 8: Make yourself the gallery admin

1. Open your gallery and click **Sign in with Google**.
2. Back in Supabase, open **SQL Editor** → **New query**, and run this with your own Google email:

   ```sql
   update public.profiles set is_admin = true
   where id = (select id from auth.users where email = 'you@gmail.com');
   ```

3. Reload the gallery. As admin you can delete anyone's notes, and remove any photo (still with the password).

To add more admins later, run the same lines with their email, after they've signed in once.

## Step 9: Add your first photo

Click **Add a photo**, choose a photo, type the line for the back and who said it, tick the rules box and click **Add to gallery**. 🎉

---

## How it stays free

Supabase's free plan includes 1 GB of photo storage and 5 GB of downloads a month (plus 5 GB served from its cache). The gallery is built to stay inside that:

- **Photos are shrunk before upload.** The full photo is about 200–400 KB, plus a small preview of about 40–80 KB.
- **The grid shows the small previews.** The full photo only loads when someone taps *Full size*.
- **24 photos load at a time,** with *Show more photos* for the rest.
- **Daily limits** of 20 photos and 100 notes per person stop anyone filling the storage.

That's roughly 2,500–3,000 photos before the 1 GB fills up.

**Keep an eye on:** Supabase → **Organization** → **Usage**.

**One thing to know:** free Supabase projects **pause after 1 week with no activity**. Any visit to the gallery counts as activity. If it does pause, Supabase emails you; open the project and click **Restore**.

## Changing things later

- **Edit text or rules:** change `index.html` on GitHub (open the file → pencil icon → *Commit changes*). Render updates the site automatically in a minute or two.
- **Change daily limits:** edit the numbers `20` and `100` in `supabase/schema.sql` and run it again in the SQL Editor. It's safe to re-run.
- **Remove a rule-breaking note as admin:** turn the photo over and click *Delete* under the note.

## Moving to Firebase later

All database, storage and sign-in code is in `js/data-supabase.js`. To move:

1. Write `js/data-firebase.js` with the same functions: `init`, `onAuthChange`, `signIn`, `signOut`, `listPhotos`, `addPhoto`, `removePhoto`, `listNotes`, `addNote`, `deleteNote`.
2. Change one line at the top of `js/app.js` from `./data-supabase.js` to `./data-firebase.js`.
3. Copy your photos and notes across. Ask Claude to help with a one-time copy script.

The page, its look and its features stay exactly the same.

## If something goes wrong

| What you see | Likely fix |
|---|---|
| *"Almost there… isn't connected to a database yet"* | `config.js` still has the placeholder values (step 4). |
| *"config.js contains a secret key"* | You pasted the secret key. Use the **publishable** key instead. |
| Google says **redirect_uri_mismatch** | The redirect URI in step 7a must be exactly `https://YOUR-PROJECT-ID.supabase.co/auth/v1/callback`. |
| After signing in you land on the wrong page | Check **Site URL** and **Redirect URLs** in step 7b match your Render address exactly. |
| *"You don't have permission to do that"* when uploading | Make sure all of `schema.sql` ran without errors (step 2). |
| Photos stop loading after a quiet week | The project paused. Open Supabase and click **Restore**. |

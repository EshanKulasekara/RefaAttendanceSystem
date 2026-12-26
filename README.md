# Event attendance system

A shared QR check-in app for invitees in the Supabase `Invitees` table. Run it as a web service, then open the same HTTPS address on the management laptop and the phones used for scanning. Check-ins are stored separately in the Supabase `attendance` table and appear on the dashboard automatically.

The app loads the `Numbers`, `Name`, `Category`, `School`, and `Table Number` columns for the guest list. School and table number values can be blank for an invitee. Other invitee fields (such as phone numbers, emails, or dates of birth) are not sent to browsers.

## Run locally

1. Install Node.js 20 or newer.
2. Ensure your populated Supabase `Invitees` table has `Numbers`, `Name`, `Category`, `School`, and `Table Number` columns. School values can be blank. In the Supabase SQL Editor, run the SQL in [`supabase/schema.sql`](./supabase/schema.sql) to create the separate attendance table.
3. Copy `.env.example` to `.env`. Set `SUPABASE_URL` and `SUPABASE_SECRET_KEY` using your Supabase project's API URL and server-only secret key. The server also accepts the legacy `SUPABASE_SERVICE_ROLE_KEY` variable.
4. Set a private event access code as `EVENT_ACCESS_CODE` in `.env`, then install dependencies and start the app:

   ```powershell
   npm ci
   npm start
   ```

5. Open `http://localhost:3000` and enter that access code.

Localhost is suitable for trying the dashboard. Phone camera access generally requires HTTPS, so use an HTTPS deployment for the event.

Never put the Supabase secret/service-role key in a `NEXT_PUBLIC_` variable, the browser code, or source control. The shared event access code protects the app's API; the secret key is used only by the Express server.

## Deploy online

Deploy this folder as a Node.js web service on a host that provides HTTPS:

- Build/install command: `npm ci`
- Start command: `npm start`
- Set `EVENT_ACCESS_CODE` to a long, private value in the host's environment settings.
- Set `SUPABASE_URL` and `SUPABASE_SECRET_KEY` in the host's environment settings. The server also accepts `SUPABASE_SERVICE_ROLE_KEY` for the legacy key format.

Attendance is stored in Supabase, so it remains available across server restarts and multiple app instances.

Open the deployed HTTPS address on the laptop and phones, enter the same event access code, and choose **Scan QR** on a phone. The dashboard can stay open on the laptop. The app also supports manual QR-number entry if a camera is unavailable. The first time, allow camera access.

## QR list and attendance data

- Each QR code must contain the corresponding value from the Supabase `Invitees.Numbers` column.
- To correct invitee details or QR numbers, update the `Invitees` table. The app loads its roster at startup, so restart or redeploy the app to pick up roster changes. Check-in records are stored separately in the Supabase `attendance` table, keyed by QR number.
- QR numbers must be unique. The app flags any duplicate QR numbers in the `Invitees` table and will not accept check-ins for those ambiguous codes.
- The dashboard searches the Supabase `Invitees` table by name as you type. Select **Check in** on the matching guest row to record attendance, or **Undo** to remove a check-in. Attendance status is shared across devices and refreshes on the dashboard every five seconds.
- The access code is shared by the laptop and scanning phones. Treat it as private, and do not put it in source control.

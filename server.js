require("dotenv").config();

const crypto = require("node:crypto");
const path = require("node:path");
const express = require("express");
const { createClient } = require("@supabase/supabase-js");

const app = express();
const port = Number(process.env.PORT || 3000);
const accessCode = process.env.EVENT_ACCESS_CODE;
const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
const inviteeColumns = 'Numbers,Name,Category,School,"Table Number"';

if (!accessCode) {
  throw new Error("Set EVENT_ACCESS_CODE to a private, hard-to-guess event access code.");
}
if (!supabaseUrl || !supabaseKey) {
  throw new Error("Set SUPABASE_URL and the server-only SUPABASE_SECRET_KEY environment variable.");
}

const supabase = createClient(supabaseUrl, supabaseKey, {
  auth: {
    autoRefreshToken: false,
    detectSessionInUrl: false,
    persistSession: false,
  },
});

function findColumn(row, name) {
  return Object.keys(row).find((column) => column.trim().toLowerCase() === name.toLowerCase());
}

function normalizeInvitees(rows) {
  if (!rows.length) {
    return [];
  }
  const columns = {
    id: findColumn(rows[0], "Numbers"),
    name: findColumn(rows[0], "Name"),
    category: findColumn(rows[0], "Category"),
    school: findColumn(rows[0], "School"),
    tableNumber: findColumn(rows[0], "Table Number"),
  };
  const missingColumns = Object.entries(columns)
    .filter(([, column]) => !column)
    .map(([field]) => field);
  if (missingColumns.length) {
    throw new Error(`Supabase table "Invitees" is missing required columns: ${missingColumns.join(", ")}.`);
  }

  const invitees = rows.map((row, index) => {
    const id = String(row[columns.id] ?? "").trim();
    const name = String(row[columns.name] ?? "").trim();
    const category = String(row[columns.category] ?? "").trim();
    const school = String(row[columns.school] ?? "").trim();
    const tableNumber = String(row[columns.tableNumber] ?? "").trim();
    if (!id || !name) {
      throw new Error(`Supabase table "Invitees" row ${index + 1} must have a QR number and name.`);
    }
    return { id, name, category, school, tableNumber };
  });
  invitees.sort((a, b) => {
    const numericDifference = Number(a.id) - Number(b.id);
    return Number.isNaN(numericDifference) || numericDifference === 0
      ? a.id.localeCompare(b.id)
      : numericDifference;
  });
  return invitees;
}

async function loadInvitees() {
  const { data: rows, error } = await supabase
    .from("Invitees")
    .select(inviteeColumns);
  throwDatabaseError(error, "Invitees table lookup");
  if (!rows.length) {
    throw new Error(
      'No invitees were returned from Supabase table "Invitees". Import the roster and verify the server uses a secret/service-role key; a publishable key with RLS may return no rows.',
    );
  }
  return normalizeInvitees(rows);
}

async function searchInvitees(name) {
  const { data: rows, error } = await supabase
    .from("Invitees")
    .select(inviteeColumns)
    .ilike("Name", `%${name}%`)
    .limit(200);
  throwDatabaseError(error, "Invitee name search");
  return normalizeInvitees(rows);
}

async function findInviteesById(id) {
  const { data: rows, error } = await supabase
    .from("Invitees")
    .select(inviteeColumns)
    .eq("Numbers", id);
  throwDatabaseError(error, "Invitee QR lookup");
  return normalizeInvitees(rows);
}

function throwDatabaseError(error, operation) {
  if (error) {
    const databaseError = new Error(`Supabase ${operation} failed: ${error.message}`);
    databaseError.cause = error;
    throw databaseError;
  }
}

async function getCheckIn(id) {
  const { data, error } = await supabase
    .from("attendance")
    .select("checked_in_at")
    .eq("qr_id", id)
    .maybeSingle();
  throwDatabaseError(error, "check-in lookup");
  return data;
}

async function withAttendanceStatus(rows, checkRosterDuplicates = false) {
  if (!rows.length) {
    return [];
  }
  const ids = [...new Set(rows.map((invitee) => invitee.id))];
  const { data: checkIns, error } = await supabase
    .from("attendance")
    .select("qr_id, checked_in_at")
    .in("qr_id", ids);
  throwDatabaseError(error, "attendance list");

  let rosterRows = rows;
  if (checkRosterDuplicates) {
    const { data, error: rosterError } = await supabase
      .from("Invitees")
      .select("Numbers")
      .in("Numbers", ids);
    throwDatabaseError(rosterError, "duplicate QR lookup");
    rosterRows = data.map((row) => ({
      id: String(row[findColumn(row, "Numbers")] ?? "").trim(),
    }));
  }

  const checkedInAtById = new Map(checkIns.map((checkIn) => [checkIn.qr_id, checkIn.checked_in_at]));
  const matchesById = new Map();
  for (const invitee of rosterRows) {
    matchesById.set(invitee.id, (matchesById.get(invitee.id) || 0) + 1);
  }
  return rows.map((invitee) => ({
    ...invitee,
    checkedInAt: checkedInAtById.get(invitee.id) || null,
    ambiguous: matchesById.get(invitee.id) > 1,
  }));
}

function matchesAccessCode(candidate) {
  if (typeof candidate !== "string") {
    return false;
  }
  const expected = Buffer.from(accessCode);
  const received = Buffer.from(candidate);
  return expected.length === received.length && crypto.timingSafeEqual(expected, received);
}

function requireAccess(req, res, next) {
  const authorization = req.get("authorization") || "";
  const token = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
  if (!matchesAccessCode(token)) {
    return res.status(401).json({ error: "Enter the event access code to continue." });
  }
  next();
}

app.disable("x-powered-by");
app.use(express.json({ limit: "4kb" }));
app.use("/vendor/html5-qrcode", express.static(path.join(__dirname, "node_modules", "html5-qrcode")));

app.post("/api/login", (req, res) => {
  if (!matchesAccessCode(req.body && req.body.code)) {
    return res.status(401).json({ error: "That access code is not correct." });
  }
  res.json({ ok: true });
});

app.get("/api/attendees", requireAccess, async (req, res) => {
  const invitees = await loadInvitees();
  const attendees = await withAttendanceStatus(invitees);
  const duplicateNamesById = new Map();
  for (const invitee of invitees) {
    const names = duplicateNamesById.get(invitee.id) || [];
    names.push(invitee.name);
    duplicateNamesById.set(invitee.id, names);
  }
  const duplicates = [...duplicateNamesById.entries()]
    .filter(([, names]) => names.length > 1)
    .map(([id, names]) => ({ id, names }));
  res.json({
    attendees,
    summary: {
      total: invitees.length,
      checkedIn: new Set(
        attendees.filter((attendee) => attendee.checkedInAt && !attendee.ambiguous)
          .map((attendee) => attendee.id),
      ).size,
      duplicateIds: duplicates,
    },
  });
});

app.get("/api/attendees/search", requireAccess, async (req, res) => {
  const query = typeof req.query.q === "string" ? req.query.q.trim() : "";
  if (query.length > 100) {
    return res.status(400).json({ error: "Name search must be 100 characters or fewer." });
  }
  if (!query) {
    return res.json({ attendees: [] });
  }

  const invitees = await searchInvitees(query);
  res.json({ attendees: await withAttendanceStatus(invitees, true) });
});

app.post("/api/check-in", requireAccess, async (req, res) => {
  const id = typeof req.body?.id === "string" ? req.body.id.trim() : "";
  if (!id) {
    return res.status(400).json({ error: "Enter or scan a QR number." });
  }

  const matches = await findInviteesById(id);
  if (!matches.length) {
    return res.status(404).json({ error: `No invitee was found for QR number ${id}.` });
  }
  if (matches.length > 1) {
    return res.status(409).json({
      error: `QR number ${id} is assigned to more than one invitee. Correct the Numbers value in the Invitees table.`,
      ambiguous: true,
      names: matches.map((invitee) => invitee.name),
    });
  }

  const invitee = matches[0];
  const { data, error } = await supabase
    .from("attendance")
    .insert({ qr_id: id })
    .select("checked_in_at")
    .single();
  if (error && error.code === "23505") {
    const existingCheckIn = await getCheckIn(id);
    if (!existingCheckIn) {
      throwDatabaseError(error, "check-in insert");
    }
    return res.json({
      attendee: invitee,
      checkedInAt: existingCheckIn.checked_in_at,
      alreadyCheckedIn: true,
    });
  }
  throwDatabaseError(error, "check-in insert");
  res.status(201).json({
    attendee: invitee,
    checkedInAt: data.checked_in_at,
    alreadyCheckedIn: false,
  });
});

app.delete("/api/check-in/:id", requireAccess, async (req, res) => {
  const id = req.params.id.trim();
  const matches = await findInviteesById(id);
  if (!matches.length) {
    return res.status(404).json({ error: `No invitee was found for QR number ${id}.` });
  }
  if (matches.length > 1) {
    return res.status(409).json({ error: `QR number ${id} is ambiguous and cannot be changed.` });
  }
  const { data, error } = await supabase
    .from("attendance")
    .delete()
    .eq("qr_id", id)
    .select("qr_id")
    .maybeSingle();
  throwDatabaseError(error, "check-in removal");
  if (!data) {
    return res.status(409).json({ error: "This invitee is not checked in." });
  }
  res.json({ ok: true });
});

app.get("/api/healthz", (req, res) => res.json({ ok: true }));
app.use(express.static(path.join(__dirname, "public")));
app.use((error, req, res, next) => {
  console.error(error);
  if (res.headersSent) {
    return next(error);
  }
  res.status(500).json({ error: "The request could not be completed. Check the server logs." });
});

async function startServer() {
  const invitees = await loadInvitees();
  app.listen(port, "0.0.0.0", () => {
    console.log(`Attendance app listening on port ${port} (${invitees.length} invitees loaded from Supabase).`);
  });
}

startServer().catch((error) => {
  console.error("Could not start attendance app:", error);
  process.exitCode = 1;
});

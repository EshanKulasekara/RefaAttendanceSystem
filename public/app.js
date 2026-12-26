const loginView = document.querySelector("#login-view");
const appView = document.querySelector("#app-view");
const loginForm = document.querySelector("#login-form");
const loginError = document.querySelector("#login-error");
const dashboardView = document.querySelector("#dashboard-view");
const scannerView = document.querySelector("#scanner-view");
const attendeeRows = document.querySelector("#attendee-rows");
const searchInput = document.querySelector("#search-input");
const categoryFilter = document.querySelector("#category-filter");
const warningPanel = document.querySelector("#data-warning");
const dashboardFeedback = document.querySelector("#dashboard-feedback");
const scanResult = document.querySelector("#scan-result");
const cameraStart = document.querySelector("#start-camera");
const cameraStop = document.querySelector("#stop-camera");
const qrScanner = new Html5Qrcode("qr-reader", { formatsToSupport: [Html5QrcodeSupportedFormats.QR_CODE] });

let accessCode = sessionStorage.getItem("eventAccessCode") || "";
let attendees = [];
let searchResults = [];
let searchRequestVersion = 0;
let searchTimer;
let cameraRunning = false;
let scanBusy = false;
let refreshTimer;

async function api(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(accessCode ? { Authorization: `Bearer ${accessCode}` } : {}),
      ...options.headers,
    },
  });
  const payload = await response.json();
  if (!response.ok) {
    if (response.status === 401) {
      lockApp();
    }
    throw new Error(payload.error || "The request could not be completed.");
  }
  return payload;
}

function lockApp() {
  accessCode = "";
  sessionStorage.removeItem("eventAccessCode");
  window.clearInterval(refreshTimer);
  stopCamera();
  appView.hidden = true;
  loginView.hidden = false;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]);
}

function formatTime(value) {
  return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(new Date(value));
}

function fillCategories() {
  const selected = categoryFilter.value;
  const categories = [...new Set(attendees.map((attendee) => attendee.category))].sort();
  categoryFilter.innerHTML = '<option value="">All categories</option>' +
    categories.map((category) => `<option value="${escapeHtml(category)}">${escapeHtml(category)}</option>`).join("");
  categoryFilter.value = categories.includes(selected) ? selected : "";
}

function renderAttendees() {
  const category = categoryFilter.value;
  const filtered = searchResults.filter((attendee) => !category || attendee.category === category);
  attendeeRows.innerHTML = filtered.map((attendee) => {
    const status = attendee.ambiguous
      ? '<span class="status status-warning">QR conflict</span>'
      : attendee.checkedInAt
        ? `<span class="status status-checked">Checked in · ${escapeHtml(formatTime(attendee.checkedInAt))}</span>`
        : '<span class="status status-waiting">Expected</span>';
    const action = attendee.ambiguous
      ? '<span class="muted">QR conflict</span>'
      : attendee.checkedInAt
        ? `<button class="text-button undo-checkin" data-id="${escapeHtml(attendee.id)}" type="button">Undo</button>`
        : `<button class="text-button name-checkin" data-id="${escapeHtml(attendee.id)}" type="button">Check in</button>`;
    return `<tr>
      <td class="guest-name">${escapeHtml(attendee.name)}</td>
      <td>${escapeHtml(attendee.school)}</td>
      <td>${escapeHtml(attendee.tableNumber)}</td>
      <td class="mono">${escapeHtml(attendee.id)}</td>
      <td>${escapeHtml(attendee.category)}</td>
      <td>${status}</td>
      <td>${action}</td>
    </tr>`;
  }).join("");
  document.querySelector("#empty-results").hidden = filtered.length !== 0;
  attendeeRows.querySelectorAll(".undo-checkin").forEach((button) => {
    button.addEventListener("click", () => undoCheckIn(button.dataset.id));
  });
  attendeeRows.querySelectorAll(".name-checkin").forEach((button) => {
    button.addEventListener("click", () => checkIn(button.dataset.id));
  });
}

async function searchInvitees() {
  const requestVersion = ++searchRequestVersion;
  const query = searchInput.value.trim();
  try {
    const result = query
      ? await api(`/api/attendees/search?q=${encodeURIComponent(query)}`)
      : { attendees };
    if (requestVersion !== searchRequestVersion) {
      return;
    }
    searchResults = result.attendees;
    renderAttendees();
  } catch (error) {
    if (requestVersion !== searchRequestVersion) {
      return;
    }
    dashboardFeedback.className = "dashboard-feedback feedback-error";
    dashboardFeedback.textContent = `Name search failed: ${error.message}`;
    dashboardFeedback.hidden = false;
  }
}

async function refreshDashboard() {
  const data = await api("/api/attendees");
  attendees = data.attendees;
  document.querySelector("#checked-in-count").textContent = data.summary.checkedIn;
  document.querySelector("#total-count").textContent = data.summary.total;
  document.querySelector("#remaining-count").textContent = data.summary.total - data.summary.checkedIn;
  fillCategories();
  await searchInvitees();

  warningPanel.hidden = data.summary.duplicateIds.length === 0;
  if (data.summary.duplicateIds.length) {
    const issues = data.summary.duplicateIds.map((duplicate) =>
      `<li>QR number <strong>${escapeHtml(duplicate.id)}</strong> is assigned to ${duplicate.names.map(escapeHtml).join(" and ")}.</li>`,
    ).join("");
    warningPanel.innerHTML = `<strong>Resolve duplicate QR numbers</strong>
      <p>These codes cannot be checked in until the Numbers values in the Invitees table are unique. Correct the table and restart the app.</p>
      <ul>${issues}</ul>`;
  }
}

function showScanMessage(kind, title, message, details = "") {
  scanResult.className = `scan-result ${kind}`;
  scanResult.innerHTML = `<span class="result-icon" aria-hidden="true">${kind === "scan-success" ? "✓" : "!"}</span>
    <h2>${escapeHtml(title)}</h2>
    <p>${escapeHtml(message)}</p>${details ? `<p class="result-details">${escapeHtml(details)}</p>` : ""}`;
}

async function checkIn(id) {
  const normalizedId = String(id).trim();
  if (!normalizedId) {
    return;
  }
  scanBusy = true;
  try {
    const result = await api("/api/check-in", {
      method: "POST",
      body: JSON.stringify({ id: normalizedId }),
    });
    const { attendee, alreadyCheckedIn, checkedInAt } = result;
    if (dashboardView.hidden) {
      const details = [
        attendee.category,
        attendee.school ? `School: ${attendee.school}` : "",
        attendee.tableNumber ? `Table Number: ${attendee.tableNumber}` : "",
        `QR ${attendee.id}`,
        alreadyCheckedIn ? `first checked in at ${formatTime(checkedInAt)}` : "",
      ].filter(Boolean).join(" · ");
      showScanMessage(
        alreadyCheckedIn ? "scan-duplicate" : "scan-success",
        alreadyCheckedIn ? "Already checked in" : "Check-in complete",
        attendee.name,
        details,
      );
    } else {
      dashboardFeedback.className = `dashboard-feedback ${alreadyCheckedIn ? "feedback-warning" : "feedback-success"}`;
      dashboardFeedback.textContent = alreadyCheckedIn
        ? `${attendee.name} was already checked in at ${formatTime(checkedInAt)}.`
        : `${attendee.name} checked in successfully.`;
      dashboardFeedback.hidden = false;
    }
    if (dashboardView.hidden === false) {
      await refreshDashboard();
    } else {
      window.setTimeout(() => refreshDashboard().catch(showError), 0);
    }
  } catch (error) {
    if (dashboardView.hidden) {
      showScanMessage(error.message.includes("assigned to more than one") ? "scan-warning" : "scan-error",
        error.message.includes("assigned to more than one") ? "QR number conflict" : "Check-in not recorded",
        error.message);
    } else {
      dashboardFeedback.className = "dashboard-feedback feedback-error";
      dashboardFeedback.textContent = error.message;
      dashboardFeedback.hidden = false;
    }
  } finally {
    window.setTimeout(() => { scanBusy = false; }, 1800);
  }
}

async function undoCheckIn(id) {
  try {
    await api(`/api/check-in/${encodeURIComponent(id)}`, { method: "DELETE" });
    await refreshDashboard();
  } catch (error) {
    showError(error);
  }
}

function showError(error) {
  showScanMessage("scan-error", "Could not update attendance", error.message);
}

async function startCamera() {
  cameraStart.disabled = true;
  try {
    await qrScanner.start(
      { facingMode: "environment" },
      { fps: 10, qrbox: { width: 240, height: 240 } },
      (decodedText) => {
        if (!scanBusy) {
          checkIn(decodedText);
        }
      },
      () => {},
    );
    cameraRunning = true;
    cameraStop.disabled = false;
  } catch (error) {
    showScanMessage("scan-error", "Camera unavailable", error.message || "Allow camera access and try again.");
  } finally {
    cameraStart.disabled = cameraRunning;
  }
}

async function stopCamera() {
  if (cameraRunning) {
    try {
      await qrScanner.stop();
    } catch (error) {
      console.error("Could not stop the QR camera:", error);
    }
    cameraRunning = false;
  }
  cameraStart.disabled = false;
  cameraStop.disabled = true;
}

async function enterApp() {
  try {
    await refreshDashboard();
    loginView.hidden = true;
    appView.hidden = false;
    window.clearInterval(refreshTimer);
    refreshTimer = window.setInterval(() => {
      if (!dashboardView.hidden) {
        refreshDashboard().catch(showError);
      }
    }, 5000);
  } catch (error) {
    loginError.textContent = error.message;
    lockApp();
  }
}

loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  loginError.textContent = "";
  const code = new FormData(loginForm).get("code");
  try {
    const response = await fetch("/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code }),
    });
    const result = await response.json();
    if (!response.ok) {
      throw new Error(result.error || "Login failed.");
    }
    accessCode = code;
    sessionStorage.setItem("eventAccessCode", accessCode);
    await enterApp();
  } catch (error) {
    loginError.textContent = error.message;
  }
});

document.querySelector("#logout-button").addEventListener("click", lockApp);
document.querySelectorAll(".tab").forEach((button) => {
  button.addEventListener("click", async () => {
    const showScanner = button.dataset.view === "scanner";
    dashboardView.hidden = showScanner;
    scannerView.hidden = !showScanner;
    document.querySelectorAll(".tab").forEach((tab) => tab.classList.toggle("active", tab === button));
    if (!showScanner) {
      await stopCamera();
      refreshDashboard().catch(showError);
    }
  });
});
searchInput.addEventListener("input", () => {
  searchRequestVersion += 1;
  window.clearTimeout(searchTimer);
  searchTimer = window.setTimeout(searchInvitees, 250);
});
categoryFilter.addEventListener("change", renderAttendees);
cameraStart.addEventListener("click", startCamera);
cameraStop.addEventListener("click", stopCamera);
document.querySelector("#manual-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const input = document.querySelector("#manual-id");
  checkIn(input.value);
  input.value = "";
});

if (accessCode) {
  enterApp();
}

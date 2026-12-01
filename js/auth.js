
const SESSION_KEY = "ccmc_rtw_session";

// Retrieve current user session
function getSession() {
  try {
    const raw = sessionStorage.getItem(SESSION_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    sessionStorage.removeItem(SESSION_KEY);
    return null;
  }
}

// Check authorized user
function requireAuth() {
  const session = getSession();

  if (!session) {
    window.location.replace("index.html");
    return null;
  }

  const state = loadState();

  const user = state.users.find(
    (u) => u.id === session.id && u.active
  );

  if (!user) {
    sessionStorage.removeItem(SESSION_KEY);
    window.location.replace("index.html");
    return null;
  }

  const updatedSession = {
    id: user.id,
    userId: user.userId,
    name: user.name,
    username: user.username,
    role: user.role
  };

  sessionStorage.setItem(
    SESSION_KEY,
    JSON.stringify(updatedSession)
  );

  return updatedSession;
}

// Logout
function logoutUser() {
  const session = getSession();
  const state = loadState();

  if (session) {
    logAudit(
      state,
      session.username,
      session.role,
      `Logged out (${session.name})`
    );

    saveState(state);
  }

  sessionStorage.removeItem(SESSION_KEY);
  window.location.replace("index.html");
}

// ID-based login
const loginForm = document.getElementById("login-form");

if (loginForm) {
  const errorBox = document.getElementById("login-error");
  const idInput = document.getElementById("user-id");

  function showLoginError(message) {
    errorBox.textContent = message;
    errorBox.classList.remove("hidden");
  }

  idInput.addEventListener("input", () => {
    idInput.value = idInput.value.replace(/\D/g, "");
    errorBox.classList.add("hidden");
  });

  loginForm.addEventListener("submit", (e) => {
    e.preventDefault();

    const userId = idInput.value.trim();

    if (!userId || !/^\d+$/.test(userId)) {
      showLoginError("Please enter a valid ID number.");
      return;
    }

    const state = loadState();

    const user = state.users.find(
      (u) => String(u.userId) === userId
    );

    if (!user) {
      logAudit(
        state,
        "Unknown User",
        "Guest",
        "Failed login attempt"
      );

      saveState(state);

      showLoginError(
        "Invalid identification number. Please try again."
      );

      return;
    }

    if (!user.active) {
      logAudit(
        state,
        user.username,
        user.role,
        "Blocked login attempt on inactive account"
      );

      saveState(state);

      showLoginError(
        "Your account is inactive. Contact the shop owner."
      );

      return;
    }

    if (!["Owner", "Staff"].includes(user.role)) {
      showLoginError("Unauthorized account role.");
      return;
    }

    const sessionData = {
      id: user.id,
      userId: user.userId,
      name: user.name,
      username: user.username,
      role: user.role
    };

    sessionStorage.setItem(
      SESSION_KEY,
      JSON.stringify(sessionData)
    );

    logAudit(
      state,
      user.username,
      user.role,
      `Successful login (${user.name})`
    );

    saveState(state);

    window.location.replace("app.html");
  });
}

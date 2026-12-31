(() => {
  const LETTERS = ["A", "B", "C", "D"];
  const CLASSES = ["a", "b", "c", "d"];
  function serverDownMessage() {
    return GuessingGamesLive.serverDownMessage();
  }

  let socket = null;
  const views = {
    auth: document.getElementById("authView"),
    lobby: document.getElementById("lobbyView"),
    question: document.getElementById("questionView"),
    board: document.getElementById("boardView"),
  };

  let state = null;
  let timerHandle = null;
  let joinInfoTimer = null;

  function show(name) {
    Object.entries(views).forEach(([key, el]) => {
      el.classList.toggle("hidden", key !== name);
    });
  }

  function setError(id, message) {
    document.getElementById(id).textContent = message || "";
  }

  function isPhoneJoinUrl(value) {
    try {
      const url = new URL(String(value || ""));
      const host = url.hostname;
      return (
        (url.protocol === "http:" || url.protocol === "https:") &&
        (url.pathname === "/play" || url.pathname === "/play.html") &&
        host !== "localhost" &&
        host !== "127.0.0.1" &&
        host !== "::1"
      );
    } catch (_error) {
      return false;
    }
  }

  async function loadJoinInfo() {
    const info = await fetch(GuessingGamesLive.gameUrl("/api/info"), { cache: "no-store" }).then((res) => res.json());
    const joinUrl = info.joinUrl;
    if (!isPhoneJoinUrl(joinUrl)) {
      setError("lobbyError", "The join link is not a phone address yet. Refresh this page.");
      return;
    }
    const joinEl = document.getElementById("joinUrl");
    joinEl.textContent = "";
    const link = document.createElement("a");
    link.href = joinUrl;
    link.textContent = joinUrl;
    joinEl.appendChild(link);
    document.getElementById("qrImage").src = GuessingGamesLive.gameUrl(
      `/api/qr?u=${encodeURIComponent(joinUrl)}&t=${Date.now()}`
    );
    setError("lobbyError", "");
    if (!joinInfoTimer) {
      joinInfoTimer = setInterval(() => {
        if (state && state.phase === "lobby") loadJoinInfo().catch(() => {});
      }, 4000);
    }
  }

  function renderPlayers(players) {
    const chips = document.getElementById("playerChips");
    chips.innerHTML = "";
    players.forEach((player) => {
      const chip = document.createElement("span");
      chip.className = "chip" + (player.connected ? "" : " offline");
      chip.textContent = player.nickname;
      chips.appendChild(chip);
    });
  }

  function renderOptions(question, reveal) {
    const root = document.getElementById("hostOptions");
    root.innerHTML = "";
    question.options.forEach((text, index) => {
      const btn = document.createElement("div");
      btn.className = `option ${CLASSES[index]}`;
      if (reveal) {
        if (index === question.answer) btn.classList.add("correct");
        else btn.classList.add("dim");
      }
      btn.innerHTML = `<span class="letter">${LETTERS[index]}</span><span></span>`;
      btn.querySelector("span:last-child").textContent = text;
      if (reveal && state.reveal) {
        const tally = document.createElement("span");
        tally.className = "tally";
        tally.textContent = String(state.reveal.tallies[index] || 0);
        btn.appendChild(tally);
      }
      root.appendChild(btn);
    });
  }

  function renderBoard(rows) {
    const body = document.getElementById("boardBody");
    body.innerHTML = "";
    if (!rows.length) {
      const tr = document.createElement("tr");
      tr.innerHTML = `<td colspan="3">No scores yet.</td>`;
      body.appendChild(tr);
      return;
    }
    rows.forEach((row) => {
      const tr = document.createElement("tr");
      tr.innerHTML = `<td></td><td></td><td class="score"></td>`;
      tr.children[0].textContent = String(row.rank);
      tr.children[1].textContent = row.nickname;
      tr.children[2].textContent = String(row.score);
      body.appendChild(tr);
    });
  }

  function tickTimer() {
    if (!state || state.phase !== "question" || !state.endsAt) return;
    const remaining = Math.max(0, Math.ceil((state.endsAt - Date.now()) / 1000));
    document.getElementById("timer").textContent = String(remaining);
  }

  function startTimer() {
    clearInterval(timerHandle);
    tickTimer();
    timerHandle = setInterval(tickTimer, 200);
  }

  function render(next) {
    state = next;
    if (state.phase === "lobby") {
      show("lobby");
      document.getElementById("playerCount").textContent = String(state.playerCount);
      document.getElementById("playerHint").textContent = state.playerCount
        ? `${state.playerCount} ${state.playerCount === 1 ? "player" : "players"} ready`
        : "Waiting for players…";
      document.getElementById("startBtn").disabled = state.playerCount < 1;
      renderPlayers(state.players);
      loadJoinInfo();
      return;
    }

    if (state.phase === "question" || state.phase === "reveal") {
      show("question");
      document.getElementById("questionMeta").textContent =
        `Round ${state.round} · Question ${state.questionInRound} of ${state.questionsPerRound}`;
      document.getElementById("answeredMeta").textContent =
        `${state.answeredCount} of ${state.playerCount} answered`;
      document.getElementById("categoryLabel").textContent = state.question.category;
      document.getElementById("questionText").textContent = state.question.text;
      renderOptions(state.question, state.phase === "reveal");
      document.getElementById("revealActions").classList.toggle("hidden", state.phase !== "reveal");
      document.getElementById("timer").textContent =
        state.phase === "reveal" ? "Time" : document.getElementById("timer").textContent;
      if (state.phase === "question") startTimer();
      else {
        clearInterval(timerHandle);
        document.getElementById("timer").textContent = "✓";
        const last = state.questionNumber >= state.totalQuestions;
        const endOfRound = state.questionInRound === state.questionsPerRound;
        document.getElementById("nextBtn").textContent = last
          ? "See final scores"
          : endOfRound
            ? "Show leaderboard"
            : "Next question";
      }
      return;
    }

    if (state.phase === "leaderboard" || state.phase === "finished") {
      show("board");
      const finished = state.phase === "finished";
      document.getElementById("boardEyebrow").textContent = finished ? "Final results" : `Round ${state.round} complete`;
      document.getElementById("boardTitle").textContent = finished ? "Final top 10" : "Top 10";
      document.getElementById("boardSubtitle").textContent = finished
        ? "Thanks for playing Guessing Games Live."
        : "Standings after 5 questions.";
      renderBoard(state.leaderboard);
      document.getElementById("continueBtn").classList.toggle("hidden", finished);
      document.getElementById("againBtn").classList.toggle("hidden", !finished);
    }
  }

  function sendAuth(password, token) {
    socket.timeout(2000).emit("host:auth", { password, token }, (err, result) => {
      if (err) {
        setError("authError", serverDownMessage());
        return;
      }
      if (!result || !result.ok) {
        sessionStorage.removeItem("ggl-host-token");
        show("auth");
        setError("authError", (result && result.error) || "Could not unlock.");
        return;
      }
      sessionStorage.setItem("ggl-host-token", result.token);
      setError("authError", "");
      render(result.state);
    });
  }

  function ensureSocket(origin) {
    if (socket || !origin || typeof io !== "function") return socket;
    socket = io(origin, {
      timeout: 2000,
      reconnectionAttempts: 3,
    });
    socket.on("state", render);
    socket.on("connect", () => {
      setError("authError", "");
      const token = sessionStorage.getItem("ggl-host-token");
      if (token) auth(null, token);
    });
    socket.on("connect_error", () => {
      if (!socket.connected) setError("authError", serverDownMessage());
    });
    return socket;
  }

  async function auth(password, token) {
    let origin = await GuessingGamesLive.ready;
    if (!origin) origin = await GuessingGamesLive.rediscover();
    if (!ensureSocket(origin)) {
      setError("authError", serverDownMessage());
      return;
    }
    if (socket.connected) {
      sendAuth(password, token);
      return;
    }

    setError("authError", "Connecting to the game server…");
    const connected = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), 2000);
      socket.once("connect", () => {
        clearTimeout(timer);
        resolve(true);
      });
      socket.connect();
    });
    if (!connected) {
      setError("authError", serverDownMessage());
      return;
    }
    sendAuth(password, token);
  }

  document.getElementById("authForm").addEventListener("submit", (event) => {
    event.preventDefault();
    auth(document.getElementById("password").value, null);
  });

  document.getElementById("startBtn").addEventListener("click", () => {
    if (!socket) return;
    socket.emit("host:start", {}, (result) => {
      setError("lobbyError", result && result.ok ? "" : (result && result.error) || "Could not start.");
    });
  });

  document.getElementById("nextBtn").addEventListener("click", () => {
    if (socket) socket.emit("host:next", {});
  });

  document.getElementById("continueBtn").addEventListener("click", () => {
    if (socket) socket.emit("host:next", {});
  });

  document.getElementById("againBtn").addEventListener("click", () => {
    if (socket) socket.emit("host:again", {});
  });

  document.getElementById("fullscreenBtn").addEventListener("click", async () => {
    try {
      if (!document.fullscreenElement) await document.documentElement.requestFullscreen();
      else await document.exitFullscreen();
    } catch (_error) {
      // Fullscreen may be unavailable.
    }
  });

  GuessingGamesLive.ready.then((origin) => {
    if (!ensureSocket(origin)) setError("authError", serverDownMessage());
  });
})();

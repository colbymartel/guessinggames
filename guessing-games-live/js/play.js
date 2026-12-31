(() => {
  const LETTERS = ["A", "B", "C", "D"];
  const CLASSES = ["a", "b", "c", "d"];
  function serverDownMessage() {
    return GuessingGamesLive.serverDownMessage();
  }
  let socket = null;

  const views = {
    join: document.getElementById("joinView"),
    wait: document.getElementById("waitView"),
    answer: document.getElementById("answerView"),
    result: document.getElementById("resultView"),
    board: document.getElementById("boardView"),
  };

  let state = null;
  let timerHandle = null;

  function show(name) {
    Object.entries(views).forEach(([key, el]) => {
      el.classList.toggle("hidden", key !== name);
    });
  }

  function saveSession(playerId, token, nickname) {
    sessionStorage.setItem("ggl-player", JSON.stringify({ playerId, token, nickname }));
  }

  function loadSession() {
    try {
      return JSON.parse(sessionStorage.getItem("ggl-player") || "null");
    } catch (_error) {
      return null;
    }
  }

  function tickTimer() {
    if (!state || state.phase !== "question" || !state.endsAt) return;
    const remaining = Math.max(0, Math.ceil((state.endsAt - Date.now()) / 1000));
    document.getElementById("playTimer").textContent = String(remaining);
  }

  function startTimer() {
    clearInterval(timerHandle);
    tickTimer();
    timerHandle = setInterval(tickTimer, 200);
  }

  function renderOptions(options, selected, locked, correctIndex) {
    const root = document.getElementById("playOptions");
    root.innerHTML = "";
    options.forEach((text, index) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `option ${CLASSES[index]}`;
      btn.disabled = locked;
      if (correctIndex != null) {
        if (index === correctIndex) btn.classList.add("correct");
        else btn.classList.add("dim");
      } else if (locked && selected !== index) {
        btn.classList.add("dim");
      }
      btn.innerHTML = `<span class="letter">${LETTERS[index]}</span><span></span>`;
      btn.querySelector("span:last-child").textContent = text;
      btn.addEventListener("click", () => {
        socket.emit("player:answer", { choice: index }, (result) => {
          if (!result || !result.ok) {
            document.getElementById("playHint").textContent =
              (result && result.error) || "Could not send that answer.";
          }
        });
      });
      root.appendChild(btn);
    });
  }

  function renderBoard(rows, nickname) {
    const body = document.getElementById("playBoardBody");
    body.innerHTML = "";
    (rows || []).forEach((row) => {
      const tr = document.createElement("tr");
      if (row.nickname === nickname) tr.classList.add("you");
      tr.innerHTML = `<td></td><td></td><td class="score"></td>`;
      tr.children[0].textContent = String(row.rank);
      tr.children[1].textContent = row.nickname;
      tr.children[2].textContent = String(row.score);
      body.appendChild(tr);
    });
  }

  function render(next) {
    state = next;
    if (!state || !state.nickname) {
      show("join");
      return;
    }

    if (state.phase === "lobby") {
      show("wait");
      document.getElementById("waitName").textContent = state.nickname;
      document.getElementById("waitCount").textContent = String(state.playerCount);
      document.getElementById("waitMessage").textContent = "Waiting for the host to start…";
      return;
    }

    if (state.phase === "question") {
      if (state.answered) {
        show("result");
        const banner = document.getElementById("resultBanner");
        banner.className = "result-banner wait";
        banner.textContent = "Locked in";
        document.getElementById("resultDetail").textContent = "Waiting for the question to end…";
        document.getElementById("resultScore").textContent = String(state.score);
      } else {
        show("answer");
        document.getElementById("playMeta").textContent =
          `Round ${state.round} · ${state.questionInRound}/${state.questionsPerRound}`;
        document.getElementById("playHint").textContent =
          "Look at the host screen, then tap your answer.";
        renderOptions(state.options, state.selected, false, null);
        startTimer();
      }
      return;
    }

    if (state.phase === "reveal") {
      show("result");
      const banner = document.getElementById("resultBanner");
      if (state.lastCorrect) {
        banner.className = "result-banner good";
        banner.textContent = `Correct · +${state.lastPoints}`;
      } else {
        banner.className = "result-banner bad";
        banner.textContent = state.answered ? "Wrong · +0" : "Time's up · +0";
      }
      document.getElementById("resultDetail").textContent = `You are #${state.rank} with ${state.score} points.`;
      document.getElementById("resultScore").textContent = String(state.score);
      return;
    }

    if (state.phase === "leaderboard" || state.phase === "finished") {
      show("board");
      document.getElementById("playBoardSubtitle").textContent =
        state.phase === "finished"
          ? `Final score: ${state.score} points · rank #${state.rank}`
          : `Your score: ${state.score} points · rank #${state.rank}`;
      renderBoard(state.leaderboard, state.nickname);
    }
  }

  function ensureSocket(origin) {
    if (socket || !origin || typeof io !== "function") return socket;
    socket = io(origin, {
      timeout: 2000,
      reconnectionAttempts: 3,
    });
    socket.on("state", render);
    socket.on("connect", () => {
      document.getElementById("joinError").textContent = "";
      const session = loadSession();
      if (!session) return;
      socket.emit("player:rejoin", session, (result) => {
        if (!result || !result.ok) {
          sessionStorage.removeItem("ggl-player");
          show("join");
          return;
        }
        render(result.state);
      });
    });
    socket.on("connect_error", () => {
      if (!socket.connected) {
        document.getElementById("joinError").textContent = serverDownMessage();
      }
    });
    return socket;
  }

  document.getElementById("joinForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const nickname = document.getElementById("nickname").value;
    let origin = await GuessingGamesLive.ready;
    if (!origin) origin = await GuessingGamesLive.rediscover();
    if (!ensureSocket(origin)) {
      document.getElementById("joinError").textContent = serverDownMessage();
      return;
    }
    if (!socket.connected) {
      document.getElementById("joinError").textContent = "Connecting to the game server…";
      const connected = await new Promise((resolve) => {
        const timer = setTimeout(() => resolve(false), 2000);
        socket.once("connect", () => {
          clearTimeout(timer);
          resolve(true);
        });
        socket.connect();
      });
      if (!connected) {
        document.getElementById("joinError").textContent = serverDownMessage();
        return;
      }
    }
    socket.timeout(2000).emit("player:join", { nickname }, (err, result) => {
      if (err) {
        document.getElementById("joinError").textContent = serverDownMessage();
        return;
      }
      if (!result || !result.ok) {
        document.getElementById("joinError").textContent =
          (result && result.error) || "Could not join.";
        return;
      }
      document.getElementById("joinError").textContent = "";
      saveSession(result.playerId, result.token, result.state.nickname);
      render(result.state);
    });
  });

  GuessingGamesLive.ready.then((origin) => {
    if (!ensureSocket(origin)) {
      document.getElementById("joinError").textContent = serverDownMessage();
    }
  });
})();

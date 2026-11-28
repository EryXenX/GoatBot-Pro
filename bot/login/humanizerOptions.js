// Maps the bot's `humanizer` config block onto @eryxenxdev/fca-v2's `humanize`
// login option. The delay doubles as the typing-indicator window inside fca:
// it shows "is typing..." for exactly the time it waits before letting the
// command through, so the two can never drift apart.

function clampInt(value, min, max, fallback) {
        const n = Number(value);
        if (!Number.isFinite(n)) return fallback;
        return Math.min(max, Math.max(min, Math.round(n)));
}

function buildHumanizeOptions(config) {
        const h = (config && config.humanizer) || {};
        // `enableTypingIndicator` predates the humanizer and still lives at the top
        // level, so read it there; `humanizer.typing` wins when a host sets both.
        const typing = h.typing !== undefined
                ? h.typing !== false
                : (config && config.enableTypingIndicator) !== false;
        const enabled = h.enable !== false;
        // fca drops the middleware entirely when disabled, which is what
        // enable=false should mean: reply instantly, no delay, no typing.
        if (!enabled) return { enabled: false };
        return {
                enabled: true,
                // Single value => a fixed delay (fca's randomBetween returns it
                // unchanged); an array => a random value in [min, max].
                reactDelayMs: Array.isArray(h.delayMs)
                        ? h.delayMs.map(v => clampInt(v, 0, 60000, 0))
                        : clampInt(h.delayMs, 0, 60000, 3000),
                cooldownMs: clampInt(h.cooldownMs, 0, 600000, 5500),
                maxPerMinute: clampInt(h.maxPerMinute, 0, 1000, 20),
                perThread: h.perThread !== false,
                // Cooldown is keyed per command name, so "/pp" then "/uid" back to
                // back both run while the same command repeated is still dropped.
                perCommand: h.perCommand !== false,
                // These control how the reply reads, not when it is allowed to
                // run, so a host that never mentions them keeps the defaults.
                typing,
                commandOnly: h.commandOnly !== false
        };
}

// The same test handlerEvents.js runs before it executes a command: the thread
// prefix (or the global one), or - when noPrefix is on and the sender is an
// admin - a bare command name. fca cannot know any of that, so it asks here
// instead of guessing that "/" and "!" start a command.
function buildCommandDetector() {
        return event => {
                const GoatBot = global.GoatBot;
                const config = GoatBot && GoatBot.config;
                if (!config || !event || typeof event.body !== "string") return false;
                const body = event.body;
                if (!body) return false;

                let prefix = config.prefix || "";
                if (event.threadID) {
                        const threadData = (global.db?.allThreadData || []).find(t => String(t.threadID) === String(event.threadID));
                        if (threadData && threadData.data && threadData.data.prefix) prefix = threadData.data.prefix;
                }
                if (prefix && body.startsWith(prefix)) return true;

                if (config.noPrefix?.enable !== true) return false;
                const admins = config.adminBot || [];
                if (!admins.includes(event.senderID)) return false;
                const head = body.trim().split(/ +/)[0].toLowerCase();
                if (!head) return false;
                const commands = GoatBot.commands;
                if (!commands) return false;
                return commands.has(head) || commands.has(GoatBot.aliases?.get(head));
        };
}

// Applied after login so a settings change takes effect without a restart.
// The humanizer instance is created inside listenMqtt, so this is a no-op
// until the socket is listening — call it again after (re)starting the listener.
function applyHumanizerToApi(api, config) {
        try {
                const humanizer = api && typeof api.getHumanizer === "function" ? api.getHumanizer() : null;
                if (!humanizer || typeof humanizer.setOptions !== "function") return false;
                const opts = buildHumanizeOptions(config);
                if (opts.enabled === false) {
                        humanizer.setOptions({ enabled: false });
                        return true;
                }
                humanizer.setOptions(opts);
                humanizer.enabled = true;
                // Which command a reply or reaction will run lives in GoatBot's own
                // maps, under the quoted message ID. Without this the cooldown keyed
                // on null for every prefix-less event, so unrelated answers in one
                // thread cancelled each other.
                humanizer.setCommandResolver(event => {
                        if (!event) return null;
                        if (event.type === "message_reaction") {
                                const entry = global.GoatBot?.onReaction?.get(event.messageID);
                                return entry?.commandName || null;
                        }
                        if (event.type === "message_reply") {
                                const quoted = event.messageReply?.messageID;
                                const entry = quoted ? global.GoatBot?.onReply?.get(quoted) : null;
                                return entry?.commandName || null;
                        }
                        return null;
                });

                return true;
        } catch {
                return false;
        }
}

// A reply or a reaction carries no prefix, so the prefix rule cannot tell whether
// fca should open a typing window: the answer is registered in GoatBot's own
// maps, keyed by the quoted message ID. Handing those lookups to the humanizer
// means typing is shown exactly when an answer really follows.
function applyHumanizerDetectors(api) {
        try {
                const humanizer = api && typeof api.getHumanizer === "function" ? api.getHumanizer() : null;
                if (!humanizer || typeof humanizer.setReplyDetector !== "function") return false;

                humanizer.setCommandDetector(buildCommandDetector());

                humanizer.setReplyDetector(event => {
                        const map = global.GoatBot && global.GoatBot.onReply;
                        const quoted = event && event.messageReply && event.messageReply.messageID;
                        if (!map || !quoted) return false;
                        return map.has(quoted);
                });

                humanizer.setReactionDetector(event => {
                        const map = global.GoatBot && global.GoatBot.onReaction;
                        if (!map || !event || !event.messageID) return false;
                        return map.has(event.messageID);
                });

                return true;
        } catch {
                return false;
        }
}

module.exports = { buildHumanizeOptions, buildCommandDetector, applyHumanizerToApi, applyHumanizerDetectors };

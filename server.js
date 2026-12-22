
const express = require("express");
const TelegramBot = require("node-telegram-bot-api");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const app = express();

app.use(express.json({ limit: "1mb" }));

const PORT = process.env.PORT || 3000;
const TOKEN = process.env.BOT_TOKEN;
const BOT_USERNAME = "EnergysServicesBot";
const WEBAPP_URL =
  process.env.WEBAPP_URL ||
  "https://earn-hub-backend.onrender.com";

if (!TOKEN) {
  console.error("BOT_TOKEN is missing!");
  process.exit(1);
}

// --------------------
// DATABASE
// --------------------

const DB_FILE = path.join(__dirname, "data.json");

function loadDB() {
  try {
    if (fs.existsSync(DB_FILE)) {
      const data = JSON.parse(fs.readFileSync(DB_FILE, "utf8"));

      return {
        connections: data.connections || {},
        pending: data.pending || {},
        codes: data.codes || {}
      };
    }
  } catch (error) {
    console.error("Database read error:", error);
  }

  return {
    connections: {},
    pending: {},
    codes: {}
  };
}

let db = loadDB();

function saveDB() {
  try {
    fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
  } catch (error) {
    console.error("Database save error:", error);
  }
}

// --------------------
// TELEGRAM BOT
// --------------------

const bot = new TelegramBot(TOKEN, {
  polling: false
});

function mainKeyboard() {
  return {
    inline_keyboard: [
      [
        {
          text: "📢 Channel ထဲ Bot ထည့်ရန်",
          url: `https://t.me/${BOT_USERNAME}?startchannel&admin=post_messages`
        }
      ],
      [
        {
          text: "👥 Group ထဲ Bot ထည့်ရန်",
          url: `https://t.me/${BOT_USERNAME}?startgroup=connect_group`
        }
      ],
      [
        {
          text: "🌐 EARN HUB ဖွင့်ရန်",
          web_app: { url: WEBAPP_URL }
        }
      ],
      [
        {
          text: "✅ ထည့်ပြီးပါပြီ - စစ်ဆေးမယ်",
          callback_data: "check_connection"
        }
      ]
    ]
  };
}

bot.onText(/\/start(?:\s+(.+))?/, async (msg, match) => {
  const userId = String(msg.from.id);
  const payload = match && match[1] ? match[1] : "";

  if (payload === "connect_channel") {
    db.pending[userId] = {
      requestedType: "channel",
      createdAt: Date.now()
    };
  }

  if (payload === "connect_group") {
    db.pending[userId] = {
      requestedType: "group",
      createdAt: Date.now()
    };
  }

  saveDB();

  const welcome =
    "👋 Welcome to EARN HUB!\n\n" +
    "📢 Channel / Group ချိတ်ဆက်ရန်\n\n" +
    "1. အောက်ကခလုတ်ကိုနှိပ်ပြီး Bot ကို သင့် Channel သို့မဟုတ် Group ထဲထည့်ပါ။\n" +
    "2. Bot ကို Admin အခွင့်အရေးပေးပါ။\n" +
    "3. ပြီးသွားရင် ဒီ Bot ဆီပြန်လာပြီး စစ်ဆေးပါ။\n\n" +
    "⚠️ Channel မှာ Bot ကို Post Messages ခွင့်ပြုထားရပါမယ်။";

  await bot.sendMessage(msg.chat.id, welcome, {
    reply_markup: mainKeyboard()
  });
});

// --------------------
// BOT MEMBERSHIP CHECK
// --------------------

bot.on("my_chat_member", async (update) => {
  try {
    const chat = update.chat;
    const actor = update.from;
    const newMember = update.new_chat_member;

    if (!chat || !actor || !newMember) return;

    const userId = String(actor.id);
    const status = newMember.status;

    const isAdmin =
      status === "administrator" ||
      status === "creator";

    if (!isAdmin) return;

    if (
      chat.type !== "channel" &&
      chat.type !== "group" &&
      chat.type !== "supergroup"
    ) {
      return;
    }

    // Check whether the person adding the bot is an admin.
    try {
      const actorMember = await bot.getChatMember(
        chat.id,
        actor.id
      );

      if (
        actorMember.status !== "administrator" &&
        actorMember.status !== "creator"
      ) {
        return;
      }
    } catch (error) {
      console.log("Actor permission check:", error.message);
      return;
    }

    const type =
      chat.type === "channel" ? "channel" : "group";

    if (type === "channel") {
      if (!chat.username) {
        await bot.sendMessage(
          userId,
          "❌ Channel ကို Public ပြုလုပ်ပြီး Username သတ်မှတ်ပေးပါ။"
        ).catch(() => {});
        return;
      }

      if (newMember.can_post_messages !== true) {
        await bot.sendMessage(
          userId,
          "❌ Bot ကို Channel မှာ Post Messages ခွင့်ပြုပေးပါ။"
        ).catch(() => {});
        return;
      }
    }

    db.pending[userId] = {
      chatId: chat.id,
      type,
      title: chat.title || "Untitled",
      username: chat.username || "",
      createdAt: Date.now()
    };

    saveDB();

    await bot.sendMessage(
      userId,
      "✅ Bot ကို Admin အဖြစ် ထည့်သွင်းထားတာ တွေ့ရှိပါပြီ။\n\n" +
      "အောက်က ခလုတ်ကိုနှိပ်ပြီး Connection ကို စစ်ဆေးပါ။",
      {
        reply_markup: {
          inline_keyboard: [
            [
              {
                text: "✅ ထည့်ပြီးပါပြီ - စစ်ဆေးမယ်",
                callback_data: "check_connection"
              }
            ],
            [
              {
                text: "🌐 EARN HUB ဖွင့်ရန်",
                web_app: { url: WEBAPP_URL }
              }
            ]
          ]
        }
      }
    ).catch(() => {});

  } catch (error) {
    console.error("my_chat_member error:", error);
  }
});

// --------------------
// CONNECTION CODE
// --------------------

bot.on("callback_query", async (query) => {
  try {
    if (query.data !== "check_connection") return;

    const userId = String(query.from.id);
    const pending = db.pending[userId];

    if (!pending || !pending.chatId) {
      await bot.answerCallbackQuery(query.id, {
        text: "❌ Connection မတွေ့ပါ။ Bot ကို Channel / Group ထဲ ထည့်ပြီး ပြန်စစ်ပါ။",
        show_alert: true
      });
      return;
    }

    const chat = await bot.getChat(pending.chatId);

    const botMember = await bot.getChatMember(
      pending.chatId,
      (await bot.getMe()).id
    );

    if (
      botMember.status !== "administrator" &&
      botMember.status !== "creator"
    ) {
      await bot.answerCallbackQuery(query.id, {
        text: "❌ Bot ကို Admin ပေးထားခြင်း မရှိပါ။",
        show_alert: true
      });
      return;
    }

    if (pending.type === "channel") {
      if (!chat.username) {
        await bot.answerCallbackQuery(query.id, {
          text: "❌ Channel သည် Public ဖြစ်ရပါမယ်။",
          show_alert: true
        });
        return;
      }

      if (botMember.can_post_messages !== true) {
        await bot.answerCallbackQuery(query.id, {
          text: "❌ Bot ကို Post Messages ခွင့်ပေးပါ။",
          show_alert: true
        });
        return;
      }
    }

    // Verify the Telegram user is an admin of this chat.
    const userMember = await bot.getChatMember(
      pending.chatId,
      query.from.id
    );

    if (
      userMember.status !== "administrator" &&
      userMember.status !== "creator"
    ) {
      await bot.answerCallbackQuery(query.id, {
        text: "❌ သင်သည် ဒီ Channel / Group ၏ Admin မဟုတ်ပါ။",
        show_alert: true
      });
      return;
    }

    const code = crypto.randomBytes(4).toString("hex");

    db.codes[code] = {
      userId,
      chatId: pending.chatId,
      type: pending.type,
      createdAt: Date.now(),
      expiresAt: Date.now() + 15 * 60 * 1000,
      used: false
    };

    saveDB();

    let memberCount = 0;

    try {
      memberCount = await bot.getChatMemberCount(
        pending.chatId
      );
    } catch (error) {
      console.log("Member count error:", error.message);
    }

    await bot.answerCallbackQuery(query.id, {
      text: "✅ စစ်ဆေးမှု အောင်မြင်ပါပြီ။"
    });

    await bot.sendMessage(
      query.message.chat.id,
      "🎉 Connection စစ်ဆေးမှု အောင်မြင်ပါပြီ။\n\n" +
      `📌 ${chat.title || "Untitled"}\n` +
      `👥 Members: ${memberCount}\n` +
      `🔑 Connection Code: ${code}\n\n` +
      "ဒီ Code ကို EARN HUB Website ထဲမှာ ထည့်ပါ။\n\n" +
      "⏳ Code သက်တမ်း 15 မိနစ်သာ ရှိပါတယ်။",
      {
        reply_markup: {
          inline_keyboard: [
            [
              {
                text: "🌐 Website မှာ ချိတ်ဆက်ရန်",
                web_app: { url: WEBAPP_URL }
              }
            ]
          ]
        }
      }
    );

  } catch (error) {
    console.error("callback_query error:", error);

    await bot.answerCallbackQuery(query.id, {
      text: "❌ စစ်ဆေးမှု မအောင်မြင်ပါ။ ပြန်ကြိုးစားပါ။",
      show_alert: true
    }).catch(() => {});
  }
});

// --------------------
// TELEGRAM WEB APP AUTH
// --------------------

function validateTelegramInitData(initData) {
  if (!initData || typeof initData !== "string") {
    return null;
  }

  try {
    const params = new URLSearchParams(initData);
    const hash = params.get("hash");

    if (!hash) return null;

    params.delete("hash");

    const authDate = Number(params.get("auth_date"));

    if (!authDate) return null;

    const now = Math.floor(Date.now() / 1000);

    // Reject data older than 24 hours or from the future.
    if (
      now - authDate > 86400 ||
      authDate > now + 60
    ) {
      return null;
    }

    const dataCheckString = [...params.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, value]) => `${key}=${value}`)
      .join("\n");

    const secretKey = crypto
      .createHmac("sha256", "WebAppData")
      .update(TOKEN)
      .digest();

    const calculatedHash = crypto
      .createHmac("sha256", secretKey)
      .update(dataCheckString)
      .digest("hex");

    const received = Buffer.from(hash, "hex");
    const calculated = Buffer.from(calculatedHash, "hex");

    if (
      received.length !== calculated.length ||
      !crypto.timingSafeEqual(received, calculated)
    ) {
      return null;
    }

    const userText = params.get("user");

    if (!userText) return null;

    const user = JSON.parse(userText);

    if (!user.id) return null;

    return user;

  } catch (error) {
    console.error("Telegram auth validation error:", error);
    return null;
  }
}

function requireTelegramUser(req, res, next) {
  const user = validateTelegramInitData(
    req.body?.initData
  );

  if (!user) {
    return res.status(401).json({
      success: false,
      message: "Telegram authentication failed."
    });
  }

  req.telegramUser = user;
  next();
}

app.post("/api/telegram/auth", (req, res) => {
  const user = validateTelegramInitData(
    req.body?.initData
  );

  if (!user) {
    return res.status(401).json({
      success: false,
      message: "Invalid Telegram authentication."
    });
  }

  res.json({
    success: true,
    user: {
      id: String(user.id),
      first_name: user.first_name || "",
      username: user.username || ""
    }
  });
});

// --------------------
// CLAIM CONNECTION
// --------------------

app.post(
  "/api/connections/claim",
  requireTelegramUser,
  async (req, res) => {
    try {
      const code = String(req.body?.code || "")
        .trim()
        .toLowerCase();

      if (!/^[a-f0-9]{8}$/.test(code)) {
        return res.status(400).json({
          success: false,
          message: "Invalid connection code."
        });
      }

      const record = db.codes[code];

      if (!record) {
        return res.status(404).json({
          success: false,
          message: "Connection code not found."
        });
      }

      if (record.used) {
        return res.status(409).json({
          success: false,
          message: "This code has already been used."
        });
      }

      if (Date.now() > record.expiresAt) {
        delete db.codes[code];
        saveDB();

        return res.status(410).json({
          success: false,
          message: "Connection code expired."
        });
      }

      const userId = String(req.telegramUser.id);

      // Only the Telegram account that generated this code can claim it.
      if (String(record.userId) !== userId) {
        return res.status(403).json({
          success: false,
          message: "This code belongs to another Telegram account."
        });
      }

      const chat = await bot.getChat(record.chatId);

      const botMember = await bot.getChatMember(
        record.chatId,
        (await bot.getMe()).id
      );

      if (
        botMember.status !== "administrator" &&
        botMember.status !== "creator"
      ) {
        return res.status(403).json({
          success: false,
          message: "Bot is no longer an administrator."
        });
      }

      if (record.type === "channel") {
        if (
          !chat.username ||
          botMember.can_post_messages !== true
        ) {
          return res.status(403).json({
            success: false,
            message: "Channel permissions are not valid."
          });
        }
      }

      let membersCount = 0;

      try {
        membersCount = await bot.getChatMemberCount(
          record.chatId
        );
      } catch (error) {
        console.log("Member count error:", error.message);
      }

      const connection = {
        id: String(chat.id),
        ownerId: userId,
        type: record.type,
        title: chat.title || "Untitled",
        username: chat.username || "",
        members_count: membersCount,
        connected_at: new Date().toISOString()
      };

      db.connections[String(chat.id)] = connection;
      record.used = true;
      record.usedAt = Date.now();

      saveDB();

      return res.json({
        success: true,
        channel: connection
      });

    } catch (error) {
      console.error("Connection claim error:", error);

      return res.status(500).json({
        success: false,
        message: "Unable to connect. Please try again."
      });
    }
  }
);

// --------------------
// GET MY CONNECTIONS
// --------------------

app.post(
  "/api/connections/list",
  requireTelegramUser,
  (req, res) => {
    try {
      const userId = String(req.telegramUser.id);

      const connections = Object.values(db.connections)
        .filter(item => String(item.ownerId) === userId);

      res.json({
        success: true,
        connections
      });

    } catch (error) {
      console.error("Connection list error:", error);

      res.status(500).json({
        success: false,
        message: "Unable to load connections."
      });
    }
  }
);

// --------------------
// HEALTH CHECK
// --------------------

app.get("/api/health", (req, res) => {
  res.json({
    success: true,
    service: "EARN HUB Backend",
    status: "running"
  });
});

// --------------------
// WEBSITE
// --------------------

app.use(express.static(__dirname));

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

// --------------------
// START SERVER + BOT
// --------------------

app.listen(PORT, async () => {
  console.log(`EARN HUB server running on port ${PORT}`);

  try {
    await bot.deleteWebHook();

    await bot.setChatMenuButton({
      menu_button: {
        type: "web_app",
        text: "Open EARN HUB",
        web_app: {
          url: WEBAPP_URL
        }
      }
    });

    await bot.startPolling();

    console.log("Telegram Bot polling started.");

  } catch (error) {
    console.error("Bot startup error:", error.message);
  }
});

bot.on("polling_error", error => {
  console.error("Telegram polling error:", error.message);
});

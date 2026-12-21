
const express = require("express");
const TelegramBot = require("node-telegram-bot-api");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const app = express();
app.use(express.json());

const PORT = process.env.PORT || 3000;
const TOKEN = process.env.BOT_TOKEN;
const BOT_USERNAME = "EnergysServicesBot";
const WEBAPP_URL = process.env.WEBAPP_URL || "https://earn-hub-backend.onrender.com";

if (!TOKEN) {
  console.error("BOT_TOKEN is missing in Render Environment Variables");
  process.exit(1);
}

const bot = new TelegramBot(TOKEN, { polling: false });
const DATA_FILE = path.join(__dirname, "data.json");

let db = { connections: {}, pending: {}, codes: {} };

try {
  if (fs.existsSync(DATA_FILE)) {
    db = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
  }
} catch (e) {
  console.error("Database load error:", e.message);
}

function saveDB() {
  fs.writeFileSync(DATA_FILE, JSON.stringify(db, null, 2));
}

function makeCode() {
  return crypto.randomBytes(4).toString("hex").toUpperCase();
}

function isAdmin(member) {
  return member && (
    member.status === "creator" ||
    member.status === "administrator"
  );
}

function mainKeyboard() {
  return {
    inline_keyboard: [
      [
        {
          text: "📢 Channel ထဲ ထည့်မယ်",
          url: `https://t.me/${BOT_USERNAME}?startchannel&admin=post_messages`
        }
      ],
      [
        {
          text: "👥 Group ထဲ ထည့်မယ်",
          url: `https://t.me/${BOT_USERNAME}?startgroup=connect_group`
        }
      ],
      [
        {
          text: "🌐 EARN HUB Mini App ဖွင့်မယ်",
          web_app: { url: WEBAPP_URL }
        }
      ],
      [
        {
          text: "🔄 ထည့်ပြီးပါပြီ - စစ်ဆေးမယ်",
          callback_data: "check_connection"
        }
      ]
    ]
  };
}

function welcomeText() {
  return `👋 EARN HUB မှ ကြိုဆိုပါတယ်။

📢 Channel / 👥 Group ချိတ်ဆက်ရန်

၁။ အောက်က ခလုတ်ကိုနှိပ်ပြီး Bot ကို သင့် Channel သို့မဟုတ် Group ထဲ ထည့်ပါ။

၂။ Bot ကို Administrator ပေးပါ။

၃။ Channel ဖြစ်ပါက Post Messages ခွင့်ပြုပါ။

၄။ ပြီးသွားရင် "ထည့်ပြီးပါပြီ - စစ်ဆေးမယ်" ကို နှိပ်ပါ။

✅ အောင်မြင်ပါက Website မှာ ထည့်သွင်းနိုင်မယ့် Connection Code ကို ပေးပါမယ်။

⚠️ Channel ချိတ်ဆက်ရန် Public Channel ဖြစ်ရပါမယ်။`;
}

// Serve website and Mini App from the same HTTPS domain
app.use(express.static(__dirname));

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

app.get("/api/health", (req, res) => {
  res.json({ ok: true, service: "EARN HUB Backend" });
});

// Bot /start
bot.onText(/^\/start(?:\s+(.+))?$/, async (msg, match) => {
  const userId = msg.from.id;
  const payload = match && match[1] ? match[1] : "";

  if (payload === "connect_channel") {
    db.pending[userId] = {
      requestedType: "channel",
      createdAt: Date.now()
    };
    saveDB();
  }

  if (payload === "connect_group") {
    db.pending[userId] = {
      requestedType: "group",
      createdAt: Date.now()
    };
    saveDB();
  }

  try {
    await bot.sendMessage(
      msg.chat.id,
      welcomeText(),
      { reply_markup: mainKeyboard() }
    );
  } catch (error) {
    console.error("Start message error:", error.message);
  }
});

// Detect bot added or promoted in channel/group
bot.on("my_chat_member", async (update) => {
  try {
    const chat = update.chat;
    const actor = update.from;
    const newMember = update.new_chat_member;

    if (!actor || !newMember) return;

    if (!["channel", "group", "supergroup"].includes(chat.type)) return;

    if (!isAdmin(newMember)) return;

    // Check that the person who added the bot is an admin
    let actorMember;
    try {
      actorMember = await bot.getChatMember(chat.id, actor.id);
    } catch (e) {
      console.log("Could not verify actor:", e.message);
      return;
    }

    if (!isAdmin(actorMember)) return;

    // Channel must be public and bot must be allowed to post
    if (chat.type === "channel") {
      if (!chat.username) {
        console.log("Private channel rejected");
        return;
      }

      if (newMember.status === "administrator" &&
          newMember.can_post_messages !== true) {
        console.log("Channel post permission missing");
        return;
      }
    }

    db.pending[actor.id] = {
      chatId: chat.id,
      type: chat.type === "channel" ? "channel" : "group",
      title: chat.title || "",
      username: chat.username || "",
      createdAt: Date.now()
    };

    saveDB();

    await bot.sendMessage(
      actor.id,
      "✅ Bot ကို Admin အဖြစ် ထည့်သွင်းထားတာ တွေ့ရှိပါပြီ။\n\nအခု \"ထည့်ပြီးပါပြီ - စစ်ဆေးမယ်\" ကို နှိပ်ပြီး အတည်ပြုပါ။",
      { reply_markup: mainKeyboard() }
    );

  } catch (error) {
    console.error("Chat member update error:", error.message);
  }
});

// Verify connection when user presses Done
bot.on("callback_query", async (query) => {
  const userId = query.from.id;

  if (query.data !== "check_connection") {
    return bot.answerCallbackQuery(query.id);
  }

  try {
    await bot.answerCallbackQuery(query.id, {
      text: "စစ်ဆေးနေပါသည်..."
    });

    const pending = db.pending[userId];

    if (!pending || !pending.chatId) {
      await bot.sendMessage(
        userId,
        "❌ ချိတ်ဆက်ထားတဲ့ Channel / Group ကို မတွေ့သေးပါ။\n\nအရင်ဆုံး Bot ကို Admin ထည့်ပြီး ပြန်စစ်ပါ။",
        { reply_markup: mainKeyboard() }
      );
      return;
    }

    const chat = await bot.getChat(pending.chatId);
    const botMember = await bot.getChatMember(
      pending.chatId,
      (await bot.getMe()).id
    );

    if (!isAdmin(botMember)) {
      throw new Error("Bot ကို Administrator ပေးထားခြင်း မရှိပါ။");
    }

    if (chat.type === "channel") {
      if (!chat.username) {
        throw new Error("Public Channel ဖြစ်ရန် လိုအပ်ပါသည်။");
      }

      if (botMember.can_post_messages !== true) {
        throw new Error("Bot ကို Post Messages ခွင့်ပြုချက် ပေးပါ။");
      }
    }

    const actorMember = await bot.getChatMember(
      pending.chatId,
      userId
    );

    if (!isAdmin(actorMember)) {
      throw new Error("သင့်အကောင့်သည် Channel / Group Admin မဟုတ်ပါ။");
    }

    const code = makeCode();
    const expiresAt = Date.now() + 15 * 60 * 1000;

    db.codes[code] = {
      userId,
      chatId: pending.chatId,
      type: chat.type === "channel" ? "channel" : "group",
      expiresAt,
      used: false
    };

    saveDB();

    const memberCount = await bot.getChatMemberCount(chat.id);

    await bot.sendMessage(
      userId,
      `🎉 ချိတ်ဆက်မှု အောင်မြင်ပါပြီ။

📌 အမည်: ${chat.title || "Telegram Group"}
📊 အဖွဲ့ဝင်: ${memberCount}

🔐 သင့် Connection Code:

<code>${code}</code>

⏳ သက်တမ်း: ၁၅ မိနစ်

အခု Website ကိုဖွင့်ပြီး အပေါ်ဆုံးက Code နေရာမှာ ထည့်ကာ အတည်ပြုပါ။`,
      {
        parse_mode: "HTML",
        reply_markup: {
          inline_keyboard: [
            [
              {
                text: "🌐 Website / Mini App ဖွင့်မယ်",
                web_app: { url: WEBAPP_URL }
              }
            ]
          ]
        }
      }
    );

  } catch (error) {
    console.error("Verification error:", error.message);

    await bot.sendMessage(
      userId,
      "❌ စစ်ဆေးမှု မအောင်မြင်ပါ။\n\n" +
      error.message +
      "\n\nခွင့်ပြုချက်များကို ပြန်စစ်ပြီး ထပ်ကြိုးစားပါ။",
      { reply_markup: mainKeyboard() }
    );
  }
});

// Claim connection code from website
app.post("/api/connections/claim", async (req, res) => {
  try {
    const code = String(req.body.code || "").trim().toUpperCase();

    if (!code || !db.codes[code]) {
      return res.status(400).json({
        error: "Connection Code မမှန်ပါ။"
      });
    }

    const record = db.codes[code];

    if (record.used) {
      return res.status(400).json({
        error: "ဒီ Code ကို အသုံးပြုပြီးပါပြီ။"
      });
    }

    if (Date.now() > record.expiresAt) {
      delete db.codes[code];
      saveDB();
      return res.status(400).json({
        error: "Connection Code သက်တမ်းကုန်သွားပါပြီ။"
      });
    }

    const chat = await bot.getChat(record.chatId);
    const members = await bot.getChatMemberCount(record.chatId);

    const connection = {
      id: chat.id,
      type: record.type,
      title: chat.title || "Telegram Account",
      username: chat.username || "",
      members_count: members,
      connected_at: new Date().toISOString()
    };

    db.connections[String(chat.id)] = connection;
    record.used = true;
    saveDB();

    return res.json({
      success: true,
      channel: connection
    });

  } catch (error) {
    console.error("Claim error:", error.message);
    res.status(500).json({
      error: "Server error: " + error.message
    });
  }
});

// Telegram Mini App initData validation
function validateTelegramInitData(initData) {
  if (!initData) return null;

  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash) return null;

  params.delete("hash");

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

  const a = Buffer.from(calculatedHash, "hex");
  const b = Buffer.from(hash, "hex");

  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }

  const authDate = Number(params.get("auth_date") || 0);
  if (!authDate || Date.now() / 1000 - authDate > 86400) {
    return null;
  }

  try {
    return JSON.parse(params.get("user") || "null");
  } catch {
    return null;
  }
}

app.post("/api/telegram/auth", (req, res) => {
  const user = validateTelegramInitData(req.body.initData);

  if (!user) {
    return res.status(401).json({
      error: "Telegram authentication failed"
    });
  }

  res.json({
    success: true,
    user: {
      id: user.id,
      first_name: user.first_name,
      username: user.username || ""
    }
  });
});

app.listen(PORT, async () => {
  console.log("EARN HUB running on port", PORT);

  try {
    await bot.deleteWebHook({ drop_pending_updates: true });

    await bot.setChatMenuButton({
      type: "web_app",
      text: "EARN HUB",
      web_app: { url: WEBAPP_URL }
    });

    await bot.startPolling({
      restart: true,
      params: {
        allowed_updates: [
          "message",
          "my_chat_member",
          "callback_query",
          "channel_post"
        ]
      }
    });

    console.log("Telegram Bot started");
    console.log("Mini App URL:", WEBAPP_URL);

  } catch (error) {
    console.error("Bot startup error:", error.message);
  }
});

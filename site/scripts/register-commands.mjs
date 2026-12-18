// Registers the /leaderboard slash command globally (servers and user installs).
// Usage: node --env-file=.env.local scripts/register-commands.mjs
const id = process.env.DISCORD_CLIENT_ID;
const auth = Buffer.from(`${id}:${process.env.DISCORD_CLIENT_SECRET}`).toString("base64");
const tok = await fetch("https://discord.com/api/v10/oauth2/token", {
  method: "POST",
  headers: { authorization: `Basic ${auth}`, "content-type": "application/x-www-form-urlencoded" },
  body: "grant_type=client_credentials&scope=applications.commands.update",
}).then((r) => r.json());
if (!tok.access_token) throw new Error(`token: ${JSON.stringify(tok)}`);

const commands = [
  {
    name: "leaderboard",
    description: "Swarmly token leaderboard",
    integration_types: [0, 1], // server install and user install
    contexts: [0, 1, 2], // servers, bot DMs, other DMs
    options: [
      {
        type: 3,
        name: "period",
        description: "Time period (default: 7 days)",
        required: false,
        choices: [
          { name: "Today", value: "today" },
          { name: "7 days", value: "week" },
          { name: "30 days", value: "month" },
          { name: "All time", value: "all" },
        ],
      },
    ],
  },
];
const res = await fetch(`https://discord.com/api/v10/applications/${id}/commands`, {
  method: "PUT",
  headers: { authorization: `Bearer ${tok.access_token}`, "content-type": "application/json" },
  body: JSON.stringify(commands),
});
console.log(res.status, (await res.json()).map?.((c) => `/${c.name}`) ?? "");

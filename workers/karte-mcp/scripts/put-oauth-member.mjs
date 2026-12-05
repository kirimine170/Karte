import { execute, quote } from "./admin.mjs";

const usage = "Usage: node scripts/put-oauth-member.mjs <Google email> <member ID|--remove> [--apply]";
const [, , email, member, option, ...extra] = process.argv;
if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$(?![\s\S])/.test(email) ||
    (member !== "--remove" && !/^KT[MO]?-[0-9]{4}(?![\s\S])/.test(member ?? "")) ||
    extra.length || (option && option !== "--apply")) {
  console.error(usage);
  process.exit(1);
}

const account = quote(email.toLowerCase());
const chatgpt = "client_id IN (SELECT client_id FROM oauth_clients WHERE gemini_member_id IS NULL)";
if (member === "--remove") {
  execute(`UPDATE oauth_grants SET write_member = NULL WHERE email = ${account} AND ${chatgpt};
DELETE FROM oauth_write_members WHERE email = ${account};`, option, usage);
} else {
  const linked = quote(member);
  execute(`INSERT INTO oauth_write_members (email, member_id)
SELECT ${account}, ${linked} WHERE EXISTS (
  SELECT 1 FROM config, json_each(config.value) AS roster WHERE config.key = 'members' AND roster.value = ${linked}
)
ON CONFLICT(email) DO UPDATE SET member_id = excluded.member_id;
UPDATE oauth_grants SET write_member = NULL WHERE email = ${account} AND write_member != ${linked} AND ${chatgpt}
  AND EXISTS (SELECT 1 FROM oauth_write_members WHERE email = ${account} AND member_id = ${linked});`, option, usage);
}

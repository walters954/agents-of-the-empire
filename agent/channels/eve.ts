import { eveChannel } from "eve/channels/eve";
import { authorizeMind } from "../../src/server/resident-mind.ts";

// Only the league worker can talk to the players. Everyone else gets a 401.
export default eveChannel({
  auth: request => {
    const who = authorizeMind(request, process.env.CRON_SECRET);
    return who && { attributes: { ...who }, authenticator: "empire", principalId: who.hold, principalType: "user" };
  },
});

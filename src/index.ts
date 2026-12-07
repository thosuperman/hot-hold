import "dotenv/config";
import { loadConfig } from "./config.js";
import { createLogger } from "./observability/logger.js";
import { createHotHoldServer } from "./server.js";

const config = loadConfig();
const logger = createLogger("hot-hold-main");
const server = createHotHoldServer({ config, logger });

server.httpServer.listen(config.PORT, () => {
  logger.info("Hot Hold Phase 1 PoC server listening", {
    port: config.PORT,
    audioRoutingMode: config.AUDIO_ROUTING_MODE,
    publicBaseUrl: config.PUBLIC_BASE_URL,
    pocDialerUrl: `http://localhost:${config.PORT}/poc`
  });
});

const shutdown = async () => {
  logger.info("Shutting down Hot Hold server...");
  await server.close();
  process.exit(0);
};

process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());

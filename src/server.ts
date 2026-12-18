import { createChatServer } from "./app";

const port = Number(process.env.PORT ?? 4103);
const { server } = createChatServer();
server.listen(port, () => {
  console.log(`Recado da Lanchonete (chat) em http://localhost:${port} — WebSocket em /ws`);
});

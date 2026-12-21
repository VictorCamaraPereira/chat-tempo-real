/**
 * Entrada na Vercel: uma função só (Fluid compute) servindo HTTP + WebSocket.
 * As rotas públicas (/ws, /api/auth/*, /api/health) chegam aqui via rewrite
 * do vercel.json com ?rota=...; os estáticos de public/ vão pelo CDN.
 * A conexão fecha quando a função atinge o limite de duração — o front
 * reconecta sozinho e reentra na sala com o token (ver public/app.js).
 * Contas/sessões/salas/histórico persistem em Blob privado
 * (BLOB_READ_WRITE_TOKEN) pra login e conversa sobreviverem entre
 * instâncias/cold starts; sem o token, cai pra memória//tmp.
 */
import { createChatServer } from "../src/app";
import { ChatManager } from "../src/chat";
import { createBlobAuthPersistence } from "../src/blob-auth";

const persistence = process.env.BLOB_READ_WRITE_TOKEN
  ? createBlobAuthPersistence()
  : undefined;

// Sem seed demo em produção: sala geral nasce vazia, sem mensagem
// fictícia (Bia/Ana/Rafa) ressuscitando a cada cold start.
const { server } = createChatServer(new ChatManager(false), undefined, persistence);

export default server;

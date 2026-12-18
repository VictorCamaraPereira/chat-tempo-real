/**
 * Entrada na Vercel: uma função só (Fluid compute) servindo HTTP + WebSocket.
 * As rotas públicas (/ws, /api/auth/*, /api/health) chegam aqui via rewrite
 * do vercel.json com ?rota=...; os estáticos de public/ vão pelo CDN.
 * A conexão fecha quando a função atinge o limite de duração — o front
 * reconecta sozinho e reentra na sala com o token (ver public/app.js).
 */
import { createChatServer } from "../src/app";

const { server } = createChatServer();

export default server;

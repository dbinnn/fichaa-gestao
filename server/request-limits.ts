import rateLimit from "express-rate-limit";
export const frontDoorLimiter = (limit = 1200) =>
  rateLimit({
    windowMs: 60000,
    limit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: {
      error:
        "Muitas tentativas de acesso. Aguarde um minuto e tente novamente.",
    },
  });
// The office shares a public IP; each authenticated account gets its own budget.
export const employeeLimiter = (limit = 180) =>
  rateLimit({
    windowMs: 60000,
    limit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    keyGenerator: (_q, r) => r.locals.user.id,
    message: {
      error: "Limite de requisições do seu acesso atingido. Aguarde um minuto.",
    },
  });

# Glossary

**Chat turn**: one user message and the assistant's answer to it, stored together or not at all. The answer is either a command reply (`confirm`, approve, reject) or a model draft with verified citations. `src/http/chat-turn.ts` owns the order: take the held command, read the context, charge the AI budget, ask the model, record. `/api/chat` and `/api/chat/stream` are its two transports.

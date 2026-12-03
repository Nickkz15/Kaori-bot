import { GoogleGenAI } from '@google/genai';
import {
    GEMINI_API_KEY,
    AI_MODEL,
    MAX_OUTPUT_TOKENS,
    MAX_AI_RETRIES,
    PERSONALITY,
    XAI_API_KEY,
    XAI_MODEL,
    GROQ_API_KEY,
    GROQ_MODEL,
    AI_REQUEST_TIMEOUT_MS,
    MAX_REPLY_CHARS
} from '../config/kaori.js';

export const ai = GEMINI_API_KEY
    ? new GoogleGenAI({ apiKey: GEMINI_API_KEY })
    : null;

const CONTINGENCY_REPLIES = [
    'Aff, travei por um segundo. Manda de novo pra mim, nya.',
    'Minha cabeça deu um branco. Tenta de novo, senpai.',
    'Tch... deu uma pane aqui. Chama de novo.',
    'Hm? Travou. Repete aí pra eu te responder direito.',
    'Eita, me perdi no meio do caminho. Manda de novo.'
];

const SAFETY_REPLIES = [
    'Não vou entrar nisso agora. Muda de assunto?',
    'Hmm, melhor a gente falar de outra coisa.',
    'Prefiro não seguir por esse caminho. Outra pergunta?'
];

const BREVITY_NUDGE_SHORT =
    'INSTRUÇÃO DE RESPOSTA: responda em UMA frase curta (cerca de 5 a 20 palavras). ' +
    'Sem parágrafo, sem introdução, sem explicação extra. Vá direto ao ponto. Sempre termine a frase. ' +
    'NÃO use menções <@id> a menos que a mensagem cite alguém ou peça explicitamente para mencionar. ' +
    'Não liste pessoas, não marque o servidor inteiro, não cite Toru/Label/Nyx/etc. sem motivo.';

const BREVITY_NUDGE_EXTENDED =
    'INSTRUÇÃO DE RESPOSTA: esta pergunta pede um pouco mais de conteúdo. ' +
    'Use 2 a 5 frases curtas — o suficiente para responder completo. ' +
    'Termine a última frase com ponto. Nunca pare no meio de uma frase ou lista. ' +
    'Sobre menções: no máximo 2 ou 3 menções <@id>; os demais cite só pelo nome, sem marcar. ' +
    'Não marque todo mundo da Allied.';

/** Extended mode: enough for a short list; keep moderate for latency. */
const EXTENDED_OUTPUT_TOKENS = Number(process.env.MAX_OUTPUT_TOKENS_EXTENDED) || 200;
/** Discord hard cap; we never soft-cut mid-sentence below this for extended. */
const DISCORD_SAFE_CHARS = 1900;

const DANGLING_TAIL =
    /\s+(mas|por[eé]m|contudo|entretanto|e|ou|porque|pra|para|com|de|da|do|das|dos|que|se|quando|como|em|na|no|nas|nos|um|uma|uns|umas|ao|à|às|aos|,|;|:|…)\s*$/i;

/**
 * Detect if the user message likely needs a longer-than-casual answer.
 */
export function detectReplyBudget(userMessage) {
    const text = String(userMessage || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/\p{M}/gu, '');
    const shortTokens = MAX_OUTPUT_TOKENS || 60;
    const shortChars = MAX_REPLY_CHARS || 280;

    // Keep this list tight: over-matching forces extended mode and slows every reply.
    const extendedPatterns = [
        /\bquem (sao|são|e|é)\b/,
        /\bquais (sao|são|as|os)\b/,
        /\bquem (voce|vc) conhece\b/,
        /\bpessoas que (voce|vc) (conhece|sabe)\b/,
        /\bquem (voce|vc) (conhece|sabe)\b/,
        /\blista(r)?\b/,
        /\bnome(s)? (das|dos|de)\b/,
        /\bmembros (da|do|de)?\b/,
        /\bdivisoes\b/,
        /\bdivisões\b/,
        /\bo que e (a |o )?allied\b/,
        /\bo que é (a |o )?allied\b/,
        /\bme explica\b/,
        /\bexplica (o|a|pra|para|como|quem|o que)\b/,
        /\bcomo funciona\b/,
        /\bme conta (sobre|mais)?\b/,
        /\bresuma\b/,
        /\bem detalhes\b/,
        /\bpasso a passo\b/,
        /\bcomo (entrar|participar|recrutar)\b/
    ];

    const needsExtended = extendedPatterns.some((re) => re.test(text));

    if (needsExtended) {
        return {
            mode: 'extended',
            maxTokens: Math.max(shortTokens, EXTENDED_OUTPUT_TOKENS),
            maxChars: DISCORD_SAFE_CHARS,
            nudge: BREVITY_NUDGE_EXTENDED
        };
    }

    return {
        mode: 'short',
        maxTokens: shortTokens,
        maxChars: shortChars,
        nudge: BREVITY_NUDGE_SHORT
    };
}

export function logAI(level, event, meta = {}) {
    const safe = {
        ts: new Date().toISOString(),
        event,
        provider: meta.provider || undefined,
        category: meta.category || undefined,
        status: meta.status ?? undefined,
        code: meta.code || undefined,
        finishReason: meta.finishReason || undefined,
        attempt: meta.attempt ?? undefined,
        durationMs: meta.durationMs ?? undefined,
        messageId: meta.messageId || undefined,
        hasText: meta.hasText ?? undefined,
        textLen: typeof meta.textLen === 'number' ? meta.textLen : undefined,
        fallbackUsed: meta.fallbackUsed ?? undefined,
        replyMode: meta.replyMode || undefined
    };
    const line = JSON.stringify(safe);
    if (level === 'error') console.error('[AI]', line);
    else if (level === 'warn') console.warn('[AI]', line);
    else console.log('[AI]', line);
}

function isNonEmptyText(value) {
    return typeof value === 'string' && value.trim().length > 0;
}

function pickLocal(list) {
    return list[Math.floor(Math.random() * list.length)];
}

/**
 * Cap Discord user mentions to avoid pinging half the server.
 * Excess <@id> are removed (names alone are fine if the model wrote them).
 */
export function limitDiscordMentions(text, maxMentions = 2) {
    if (!isNonEmptyText(text) || maxMentions < 0) return text;
    let n = 0;
    return text
        .replace(/<@!?\d+>/g, (m) => {
            n += 1;
            return n <= maxMentions ? m : '';
        })
        .replace(/[ \t]{2,}/g, ' ')
        .replace(/\s+([,.!?])/g, '$1')
        .trim();
}

function endsComplete(text) {
    return /[.!?…)]$/.test(String(text || '').trim());
}

function lastSentenceEnd(text) {
    const s = String(text || '');
    let best = -1;
    for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        if (ch === '.' || ch === '!' || ch === '?' || ch === '…') {
            best = i;
        }
    }
    return best;
}

/**
 * HARD RULE: never return text that ends mid-sentence or on a dangling conjunction.
 */
export function finalizeReply(text, { maxChars = null, partial = false } = {}) {
    if (!isNonEmptyText(text)) return text;
    let t = text.trim();

    if (maxChars && t.length > maxChars) {
        const window = t.slice(0, maxChars);
        const end = lastSentenceEnd(window);
        if (end >= Math.floor(maxChars * 0.25)) {
            t = window.slice(0, end + 1).trim();
        } else if (t.length > DISCORD_SAFE_CHARS) {
            const end2 = lastSentenceEnd(t.slice(0, DISCORD_SAFE_CHARS));
            if (end2 >= 0) t = t.slice(0, end2 + 1).trim();
            else t = t.slice(0, DISCORD_SAFE_CHARS).trim();
        }
    }

    if (partial || !endsComplete(t)) {
        const end = lastSentenceEnd(t);
        if (end >= 0) {
            t = t.slice(0, end + 1).trim();
        } else {
            t = t.replace(DANGLING_TAIL, '').trim();
            if (!endsComplete(t) && t.length > 0) {
                t = t.replace(/[,:;\-–—]+$/u, '').trim();
            }
        }
    }

    t = t.replace(DANGLING_TAIL, '').trim();

    if (t.length > 2000) {
        const end = lastSentenceEnd(t.slice(0, 1900));
        t = end >= 0 ? t.slice(0, end + 1).trim() : t.slice(0, 1900).trim();
    }

    return t;
}

/** @deprecated use finalizeReply */
export function softTrimReply(text, maxChars = MAX_REPLY_CHARS || 280) {
    return finalizeReply(text, { maxChars, partial: false });
}

export function extractGeminiText(response) {
    const result = {
        text: null,
        finishReason: null,
        blocked: false,
        blockReason: null,
        partial: false,
        rawCandidates: 0
    };

    if (!response || typeof response !== 'object') {
        return result;
    }

    const promptFeedback = response.promptFeedback;
    if (promptFeedback?.blockReason) {
        result.blocked = true;
        result.blockReason = String(promptFeedback.blockReason);
        return result;
    }

    const candidates = Array.isArray(response.candidates) ? response.candidates : [];
    result.rawCandidates = candidates.length;

    if (candidates.length === 0) {
        if (isNonEmptyText(response.text)) {
            result.text = response.text.trim();
            result.finishReason = 'STOP';
        }
        return result;
    }

    const first = candidates[0] || {};
    const finishReason = first.finishReason || first.finish_reason || null;
    result.finishReason = finishReason ? String(finishReason) : null;

    const safetyFinish = ['SAFETY', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'IMAGE_SAFETY'];
    if (finishReason && safetyFinish.includes(String(finishReason).toUpperCase())) {
        result.blocked = true;
        result.blockReason = String(finishReason);
        return result;
    }

    if (isNonEmptyText(response.text)) {
        result.text = response.text.trim();
    } else {
        const parts = first.content?.parts;
        if (Array.isArray(parts)) {
            const joined = parts
                .map((p) => (typeof p?.text === 'string' ? p.text : ''))
                .join('')
                .trim();
            if (joined) result.text = joined;
        }
    }

    const upper = result.finishReason ? result.finishReason.toUpperCase() : '';
    if (upper === 'MAX_TOKENS' || upper === 'CONTINUATION') {
        result.partial = true;
    }

    return result;
}

export function classifyError(error) {
    const rawStatus =
        error?.status ??
        error?.statusCode ??
        error?.response?.status ??
        error?.code ??
        null;

    const statusText = String(rawStatus ?? '').toLowerCase();
    const numericStatus = /^\d+$/.test(statusText) ? Number(statusText) : null;
    const status = numericStatus ?? rawStatus;
    const message = String(error?.message || error || '').toLowerCase();
    const code = String(error?.code || '').toLowerCase();
    const name = String(error?.name || '');

    if (numericStatus === 401 || numericStatus === 403) {
        return { category: 'auth', retryable: false, status: numericStatus };
    }
    if (numericStatus === 400 || numericStatus === 404) {
        return { category: 'invalid_request', retryable: false, status: numericStatus };
    }
    if (
        numericStatus === 429 ||
        statusText.includes('resource_exhausted') ||
        message.includes('resource exhausted') ||
        message.includes('resource_exhausted')
    ) {
        return { category: 'rate_limit', retryable: true, status };
    }
    if (
        (numericStatus !== null && numericStatus >= 500) ||
        statusText === 'unavailable' ||
        message.includes('temporarily unavailable') ||
        message.includes('indisponível temporariamente') ||
        message.includes('indisponivel temporariamente') ||
        message.includes('service unavailable') ||
        message.includes('overloaded')
    ) {
        return { category: 'server', retryable: true, status };
    }
    if (
        name === 'AbortError' ||
        message.includes('timeout') ||
        message.includes('etimedout') ||
        message.includes('econnreset') ||
        message.includes('econnrefused') ||
        message.includes('fetch failed') ||
        message.includes('network') ||
        message.includes('socket') ||
        code.includes('econnreset') ||
        code.includes('econnrefused') ||
        code.includes('etimedout')
    ) {
        return { category: 'network', retryable: true, status: status || null };
    }
    return { category: 'unknown', retryable: false, status };
}

export function isTransientGeminiFailure(category) {
    return ['empty', 'server', 'network', 'rate_limit', 'unknown'].includes(category);
}

function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
}

function withTimeout(promise, ms, label = 'request') {
    if (!ms || ms <= 0) return promise;
    let timer;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => {
            const err = new Error(`${label}_timeout`);
            err.name = 'AbortError';
            err.status = 408;
            reject(err);
        }, ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function callGemini({ contents, systemInstruction, maxOutputTokens, maxChars, messageId, replyMode }) {
    if (!ai) {
        const err = new Error('gemini_not_configured');
        err.status = 401;
        throw err;
    }

    const maxAttempts = Math.max(1, (MAX_AI_RETRIES ?? 1) + 1);
    let lastError = null;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const started = Date.now();
        try {
            const response = await withTimeout(
                ai.models.generateContent({
                    model: AI_MODEL,
                    contents,
                    config: {
                        systemInstruction,
                        maxOutputTokens: maxOutputTokens ?? MAX_OUTPUT_TOKENS,
                        temperature: 0.9
                    }
                }),
                AI_REQUEST_TIMEOUT_MS,
                'gemini'
            );

            const extracted = extractGeminiText(response);
            const durationMs = Date.now() - started;

            if (extracted.blocked) {
                logAI('warn', 'gemini_blocked', {
                    provider: 'gemini',
                    category: 'safety',
                    finishReason: extracted.finishReason,
                    code: extracted.blockReason,
                    attempt,
                    durationMs,
                    messageId,
                    replyMode
                });
                return {
                    ok: false,
                    category: 'safety',
                    text: null,
                    finishReason: extracted.finishReason,
                    provider: 'gemini'
                };
            }

            if (isNonEmptyText(extracted.text)) {
                const trimmed = finalizeReply(extracted.text.trim(), {
                    maxChars,
                    partial: extracted.partial
                });
                if (!isNonEmptyText(trimmed)) {
                    logAI('warn', 'gemini_empty_after_finalize', {
                        provider: 'gemini',
                        category: 'empty',
                        finishReason: extracted.finishReason,
                        attempt,
                        durationMs,
                        messageId,
                        replyMode
                    });
                    lastError = { category: 'empty', retryable: attempt + 1 < maxAttempts };
                    if (attempt + 1 < maxAttempts) {
                        await sleep(200);
                        continue;
                    }
                    return {
                        ok: false,
                        category: 'empty',
                        text: null,
                        finishReason: extracted.finishReason,
                        provider: 'gemini'
                    };
                }
                logAI('info', 'gemini_ok', {
                    provider: 'gemini',
                    category: extracted.partial ? 'partial' : 'ok',
                    finishReason: extracted.finishReason,
                    attempt,
                    durationMs,
                    messageId,
                    hasText: true,
                    textLen: trimmed.length,
                    replyMode
                });
                return {
                    ok: true,
                    category: extracted.partial ? 'partial' : 'ok',
                    text: trimmed,
                    finishReason: extracted.finishReason,
                    provider: 'gemini'
                };
            }

            logAI('warn', 'gemini_empty', {
                provider: 'gemini',
                category: 'empty',
                finishReason: extracted.finishReason,
                attempt,
                durationMs,
                messageId,
                hasText: false,
                replyMode
            });
            lastError = { category: 'empty', retryable: attempt + 1 < maxAttempts };
            if (attempt + 1 < maxAttempts) {
                await sleep(250 + Math.floor(Math.random() * 150));
                continue;
            }
            return {
                ok: false,
                category: 'empty',
                text: null,
                finishReason: extracted.finishReason,
                provider: 'gemini'
            };
        } catch (error) {
            const classified = classifyError(error);
            lastError = classified;
            logAI('error', 'gemini_error', {
                provider: 'gemini',
                category: classified.category,
                status: classified.status,
                attempt,
                durationMs: Date.now() - started,
                messageId,
                replyMode
            });

            if (!classified.retryable || attempt + 1 >= maxAttempts) {
                return {
                    ok: false,
                    category: classified.category,
                    text: null,
                    finishReason: null,
                    provider: 'gemini',
                    status: classified.status
                };
            }

            let wait =
                classified.category === 'server' || classified.category === 'network'
                    ? 400 + Math.floor(Math.random() * 300)
                    : 600 + attempt * 400;

            const retryAfter =
                error?.headers?.get?.('retry-after') || error?.response?.headers?.['retry-after'];
            if (retryAfter) {
                const sec = Number(retryAfter);
                if (!Number.isNaN(sec) && sec > 0) wait = Math.min(sec * 1000, 3000);
            }
            wait = Math.min(wait, 3000);
            await sleep(wait);
        }
    }

    return {
        ok: false,
        category: lastError?.category || 'unknown',
        text: null,
        finishReason: null,
        provider: 'gemini',
        status: lastError?.status
    };
}

async function callGroq({ systemInstruction, history, userMessage, maxTokens, maxChars, messageId, replyMode }) {
    if (!GROQ_API_KEY) {
        return { ok: false, category: 'not_configured', text: null, provider: 'groq' };
    }

    const started = Date.now();
    try {
        const messages = [];

        if (Array.isArray(history)) {
            for (const m of history) {
                if (!m || !isNonEmptyText(m.content)) continue;
                const role = m.role === 'assistant' || m.role === 'model' ? 'assistant' : 'user';
                messages.push({ role, content: String(m.content).slice(0, 500) });
            }
        }

        // GPT-OSS recommends placing instructions in a user message, not a system role.
        messages.push({
            role: 'user',
            content: `INSTRUÇÕES DE PERSONALIDADE E COMPORTAMENTO:\n${systemInstruction}\n\n${userMessage}`
        });

        const response = await withTimeout(
            fetch('https://api.groq.com/openai/v1/chat/completions', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${GROQ_API_KEY}`
                },
                body: JSON.stringify({
                    model: GROQ_MODEL || 'openai/gpt-oss-120b',
                    messages,
                    // GPT-OSS uses a reasoning budget within completion tokens.
                    max_completion_tokens: Math.max(maxTokens || MAX_OUTPUT_TOKENS || 60, 256),
                    reasoning_effort: 'low',
                    include_reasoning: false,
                    temperature: 0.9
                })
            }),
            Math.min(AI_REQUEST_TIMEOUT_MS || 45000, 20000),
            'groq'
        );

        if (!response.ok) {
            const classified = classifyError({ status: response.status, message: `groq_http_${response.status}` });
            logAI('error', 'groq_error', {
                provider: 'groq',
                category: classified.category,
                status: response.status,
                durationMs: Date.now() - started,
                messageId,
                replyMode
            });
            return {
                ok: false,
                category: classified.category,
                text: null,
                provider: 'groq',
                status: response.status
            };
        }

        const data = await response.json();
        const text = data?.choices?.[0]?.message?.content;

        if (!isNonEmptyText(text)) {
            logAI('warn', 'groq_empty', {
                provider: 'groq',
                category: 'empty',
                durationMs: Date.now() - started,
                messageId,
                hasText: false,
                replyMode
            });
            return { ok: false, category: 'empty', text: null, provider: 'groq' };
        }

        const trimmed = finalizeReply(text.trim(), { maxChars, partial: false });
        if (!isNonEmptyText(trimmed)) {
            return { ok: false, category: 'empty', text: null, provider: 'groq' };
        }

        logAI('info', 'groq_ok', {
            provider: 'groq',
            category: 'ok',
            durationMs: Date.now() - started,
            messageId,
            hasText: true,
            textLen: trimmed.length,
            fallbackUsed: true,
            replyMode
        });

        return { ok: true, category: 'ok', text: trimmed, provider: 'groq' };
    } catch (error) {
        const classified = classifyError(error);
        logAI('error', 'groq_error', {
            provider: 'groq',
            category: classified.category,
            status: classified.status,
            durationMs: Date.now() - started,
            messageId,
            replyMode
        });
        return {
            ok: false,
            category: classified.category,
            text: null,
            provider: 'groq',
            status: classified.status
        };
    }
}

async function callGrok({ systemInstruction, history, userMessage, maxTokens, maxChars, messageId, replyMode }) {
    if (!XAI_API_KEY) {
        return { ok: false, category: 'not_configured', text: null, provider: 'xai' };
    }

    const started = Date.now();
    try {
        const messages = [{ role: 'system', content: systemInstruction }];

        if (Array.isArray(history)) {
            for (const m of history) {
                if (!m || !isNonEmptyText(m.content)) continue;
                const role = m.role === 'assistant' || m.role === 'model' ? 'assistant' : 'user';
                messages.push({ role, content: String(m.content).slice(0, 500) });
            }
        }

        messages.push({ role: 'user', content: userMessage });

        const body = {
            model: XAI_MODEL || 'grok-3-mini',
            messages,
            max_tokens: maxTokens || MAX_OUTPUT_TOKENS || 60,
            temperature: 0.9
        };

        const response = await withTimeout(
            fetch('https://api.x.ai/v1/chat/completions', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${XAI_API_KEY}`
                },
                body: JSON.stringify(body)
            }),
            Math.min(AI_REQUEST_TIMEOUT_MS || 45000, 20000),
            'xai'
        );

        const status = response.status;
        if (!response.ok) {
            const classified = classifyError({ status, message: `xai_http_${status}` });
            logAI('error', 'xai_error', {
                provider: 'xai',
                category: classified.category,
                status,
                durationMs: Date.now() - started,
                messageId,
                replyMode
            });
            return {
                ok: false,
                category: classified.category,
                text: null,
                provider: 'xai',
                status
            };
        }

        const data = await response.json();
        const text = data?.choices?.[0]?.message?.content;

        if (!isNonEmptyText(text)) {
            logAI('warn', 'xai_empty', {
                provider: 'xai',
                category: 'empty',
                durationMs: Date.now() - started,
                messageId,
                hasText: false,
                replyMode
            });
            return { ok: false, category: 'empty', text: null, provider: 'xai' };
        }

        const trimmed = finalizeReply(text.trim(), { maxChars, partial: false });
        logAI('info', 'xai_ok', {
            provider: 'xai',
            category: 'ok',
            durationMs: Date.now() - started,
            messageId,
            hasText: true,
            textLen: trimmed.length,
            fallbackUsed: true,
            replyMode
        });

        return { ok: true, category: 'ok', text: trimmed, provider: 'xai' };
    } catch (error) {
        const classified = classifyError(error);
        logAI('error', 'xai_error', {
            provider: 'xai',
            category: classified.category,
            status: classified.status,
            durationMs: Date.now() - started,
            messageId,
            replyMode
        });
        return {
            ok: false,
            category: classified.category,
            text: null,
            provider: 'xai',
            status: classified.status
        };
    }
}

export async function generateKaoriReply({
    history = [],
    userMessage,
    systemInstruction = PERSONALITY,
    extraContext = '',
    messageId = null
}) {
    const budget = detectReplyBudget(userMessage);

    // Keep history short for latency (last 2 turns).
    const recent = (Array.isArray(history) ? history : []).slice(-4);
    const historyGemini = recent.map((m) => ({
        role: m.role === 'assistant' || m.role === 'model' ? 'model' : 'user',
        parts: [{ text: String(m.content || '').slice(0, 220) }]
    }));

    const fullUserText = [
        extraContext || '',
        budget.nudge,
        `MENSAGEM:\n${userMessage}`
    ]
        .filter(Boolean)
        .join('\n\n');

    const contents = [
        ...historyGemini,
        {
            role: 'user',
            parts: [{ text: fullUserText }]
        }
    ];

    const geminiResult = await callGemini({
        contents,
        systemInstruction,
        maxOutputTokens: budget.maxTokens,
        maxChars: budget.maxChars,
        messageId,
        replyMode: budget.mode
    });

    if (geminiResult.ok && isNonEmptyText(geminiResult.text)) {
        const maxMentions = budget.mode === 'extended' ? 3 : 1;
        let text = finalizeReply(geminiResult.text.trim(), {
            maxChars: budget.maxChars,
            partial: geminiResult.category === 'partial'
        });
        text = limitDiscordMentions(text, maxMentions);
        return {
            text,
            provider: 'gemini',
            category: geminiResult.category,
            fromContingency: false,
            replyMode: budget.mode
        };
    }

    if (geminiResult.category === 'safety') {
        const text = pickLocal(SAFETY_REPLIES);
        logAI('info', 'contingency_safety', {
            provider: 'local',
            category: 'safety',
            messageId,
            hasText: true,
            textLen: text.length,
            replyMode: budget.mode
        });
        return {
            text,
            provider: 'local',
            category: 'safety',
            fromContingency: true,
            replyMode: budget.mode
        };
    }

    if (isTransientGeminiFailure(geminiResult.category) && GROQ_API_KEY) {
        const groqResult = await callGroq({
            systemInstruction,
            history: recent,
            userMessage: fullUserText,
            maxTokens: budget.maxTokens,
            maxChars: budget.maxChars,
            messageId,
            replyMode: budget.mode
        });

        if (groqResult.ok && isNonEmptyText(groqResult.text)) {
            const maxMentions = budget.mode === 'extended' ? 3 : 1;
            let text = finalizeReply(groqResult.text.trim(), { maxChars: budget.maxChars });
            text = limitDiscordMentions(text, maxMentions);
            return {
                text,
                provider: 'groq',
                category: groqResult.category,
                fromContingency: false,
                replyMode: budget.mode
            };
        }
    }

    // Keep the pre-existing xAI integration as a tertiary fallback, when configured.
    if (isTransientGeminiFailure(geminiResult.category) && XAI_API_KEY) {
        const grokResult = await callGrok({
            systemInstruction,
            history: recent,
            userMessage: fullUserText,
            maxTokens: budget.maxTokens,
            maxChars: budget.maxChars,
            messageId,
            replyMode: budget.mode
        });

        if (grokResult.ok && isNonEmptyText(grokResult.text)) {
            const maxMentions = budget.mode === 'extended' ? 3 : 1;
            let text = finalizeReply(grokResult.text.trim(), { maxChars: budget.maxChars });
            text = limitDiscordMentions(text, maxMentions);
            return {
                text,
                provider: 'xai',
                category: grokResult.category,
                fromContingency: false,
                replyMode: budget.mode
            };
        }
    }

    const text = pickLocal(CONTINGENCY_REPLIES);
    logAI('warn', 'contingency_local', {
        provider: 'local',
        category: geminiResult.category || 'unknown',
        status: geminiResult.status,
        messageId,
        hasText: true,
        textLen: text.length,
        fallbackUsed: Boolean(GROQ_API_KEY || XAI_API_KEY),
        replyMode: budget.mode
    });

    return {
        text,
        provider: 'local',
        category: geminiResult.category || 'unknown',
        fromContingency: true,
        replyMode: budget.mode
    };
}

export function ensureSendableText(text, fallback = null) {
    if (isNonEmptyText(text)) {
        return finalizeReply(text.trim(), { maxChars: null, partial: !endsComplete(text) });
    }
    return isNonEmptyText(fallback) ? fallback.trim() : pickLocal(CONTINGENCY_REPLIES);
}

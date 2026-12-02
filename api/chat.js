// Función serverless de Vercel: recibe la conversación y responde con Gemini.
// No guarda conversaciones: solo registra números de uso y costo (ver _uso.js).
import { buildSystemPrompt, esquemaRespuesta, MODULOS_VALIDOS, ritmoDe, pasoMaximo } from './_prompt.js';
import { llamarGemini, mensajeErrorGemini, MODEL } from './_gemini.js';
import { registrarUso } from './_uso.js';

const MAX_MENSAJES = 40;        // ~20 intercambios
const MAX_CHARS_MENSAJE = 20000; // ~3 hojas pegadas holgadas
const MAX_CHARS_TOTAL = 80000;

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Método no permitido' });
  }
  if (!process.env.GEMINI_API_KEY) {
    return res.status(500).json({ error: 'Falta configurar GEMINI_API_KEY en Vercel.' });
  }

  const { modulo, messages, conversacion } = req.body || {};
  const error = validar(modulo, messages);
  if (error) return res.status(400).json({ error });

  const intercambio = messages.filter((m) => m.role === 'user').length;
  const cierre = esCierre(messages);

  try {
    const r = await llamarGemini({
      systemInstruction: { parts: [{ text: buildSystemPrompt(modulo, messages, cierre) }] },
      contents: messages.map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      })),
      generationConfig: {
        temperature: 0.7,
        maxOutputTokens: 4096,
        // Limita el "pensamiento" interno: sin límite, la primera respuesta de la sesión 2 pasó los 60 s.
        thinkingConfig: { thinkingBudget: 1024 },
        responseMimeType: 'application/json',
        responseSchema: esquemaRespuesta(modulo),
      },
    });

    // Se registra el costo aunque la respuesta venga vacía: Google la cobra igual.
    if (r.usage) {
      await registrarUso({ tipo: 'chat', modulo, conversacion, intercambio, modelo: MODEL, usage: r.usage });
    }

    if (!r.ok) {
      // Solo se registra el código de error, nunca el texto de la persona.
      console.error('Gemini error', r.status, r.data?.error?.status);
      return res.status(502).json({ error: mensajeErrorGemini(r.status) });
    }
    if (!r.texto) {
      console.error('Gemini sin texto', r.data?.candidates?.[0]?.finishReason, r.data?.promptFeedback?.blockReason);
      return res.status(502).json({
        error: 'No llegó una respuesta. Prueba reformulando tu último mensaje o habla con el facilitador.',
      });
    }
    const { mensaje, tarjeta, paso } = interpretar(r.texto);
    if (!mensaje) {
      console.error('Gemini respuesta sin mensaje');
      return res.status(502).json({ error: 'No llegó una respuesta. Vuelve a intentarlo.' });
    }
    // El servidor decide hasta qué paso puede llegar la barra (salvo que la persona pida cerrar).
    const pasoFinal = cierre ? paso : Math.min(paso || 1, pasoMaximo(modulo, ritmoDe(modulo, messages).etapa));
    return res.status(200).json({ reply: mensaje, tarjeta, paso: pasoFinal });
  } catch (e) {
    console.error('Fallo de red con Gemini', e?.name);
    const lento = e?.name === 'TimeoutError' || e?.name === 'AbortError';
    return res.status(504).json({
      error: lento ? 'La respuesta está tardando más de lo normal. Toca "Reintentar".' : 'Problema de conexión. Vuelve a intentarlo.',
    });
  }
}

// La respuesta llega como JSON {mensaje, tarjeta}. Si por algo no es JSON válido, se usa el texto tal cual.
function interpretar(texto) {
  try {
    const d = JSON.parse(texto);
    const mensaje = typeof d?.mensaje === 'string' ? d.mensaje.trim() : '';
    const tarjeta = d?.tarjeta && typeof d.tarjeta === 'object' ? d.tarjeta : null;
    const paso = [1, 2, 3, 4].includes(d?.paso) ? d.paso : null;
    return { mensaje: ordenar(sinMuletilla(mensaje)), tarjeta, paso };
  } catch {
    return { mensaje: texto.trim().startsWith('{') ? '' : sinMuletilla(texto.trim()), tarjeta: null, paso: null };
  }
}

// Gemini tiende a empezar con "Entiendo." aunque la pauta lo prohíbe: se quita aquí.
function sinMuletilla(t) {
  const r = t.replace(/^(entiendo|claro|ya veo|comprendo|perfecto|genial|excelente|qué bien|muy bien|gracias por)\b[^.,:!\n]{0,40}?[.,:!]\s*/i, '')
    // "Entiendo que …" / "Gracias por …": se quita la frase completa (es eco, no contenido).
    .replace(/^(entiendo que|gracias por)[^.!?\n]{0,160}[.!]\s*/i, '');
  return r ? r.charAt(0).toUpperCase() + r.slice(1) : t;
}

// Gemini a veces pierde los saltos de línea en modo JSON ("EXPERIMENTO 1Quiero explorar: …").
// Se reponen antes de los títulos de bloque y de los campos de cada experimento.
const TITULOS = [
  'LO QUE SE REPITE', 'LO QUE NO ENCAJA DEL TODO', 'LO QUE PARECE MÁS CLARO', 'LO QUE TODAVÍA NO ESTÁ CLARO',
  'LO QUE HOY PARECE MÁS CLARO', 'LO QUE TODAVÍA NECESITO ENTENDER DE MÍ', 'LO QUE NECESITO DESCUBRIR DEL MUNDO',
  'UNA EXPLORACIÓN QUE VALDRÍA LA PENA HACER', 'UNA CONVERSACIÓN QUE PODRÍA SER VALIOSA',
  'LO QUE ESTÁ ALINEADO', 'EL CAPITAL QUE PODRÍA UTILIZAR DE OTRA MANERA', 'UNA COMBINACIÓN CON POTENCIAL',
  'UNA TENSIÓN IMPORTANTE', 'LO QUE TODAVÍA NECESITA COMPROBAR', 'PREGUNTA BRÚJULA', 'EXPERIMENTOS', 'EXPERIMENTO \\d+',
];
const CAMPOS_EXP = [
  'Quiero explorar:', 'La pregunta que quiero responder:', 'Pregunta:', 'Qué podría hacer:', 'Qué haría:',
  'Con quién / dónde:', 'Con quién o dónde:', 'Qué evidencia buscaría:', 'Evidencia:',
];
const escapar = (x) => x.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
// Solo se corta cuando el título o campo viene pegado a texto anterior (no tras salto de línea, viñeta ni " / ").
const RE_TITULO = new RegExp(`(?<=[^\\s•/])[ \\t]*(${TITULOS.join('|')})(?![a-záéíóúñ])[ \\t]*:?[ \\t]*`, 'g');
const RE_CAMPO = new RegExp(`(?<=[^\\s•/])[ \\t]*(${CAMPOS_EXP.map(escapar).join('|')})`, 'g');
function ordenar(t) {
  return t
    .replace(RE_TITULO, '\n\n$1\n')
    .replace(RE_CAMPO, '\n$1')
    .replace(/([a-záéíóúñ)"”][.!?])([A-ZÁÉÍÓÚÑ¿])/g, '$1\n\n$2') // frases pegadas: "arriba.Cuando"
    .replace(/([:.!?])[ \t]+([1-5])\.[ \t]+(?=[A-ZÁÉÍÓÚÑ¿])/g, '$1\n\n$2. ') // lista numerada en un párrafo: "concretos: 1. … 2. …"
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// El botón "Cerrar conversación" envía un texto fijo (ver MENSAJE_CIERRE en src/App.jsx).
function esCierre(messages) {
  const u = messages[messages.length - 1]?.content || '';
  return /^Se nos acabó el tiempo\./.test(u);
}

function validar(modulo, messages) {
  if (!MODULOS_VALIDOS.includes(modulo)) return 'Módulo inválido.';
  if (!Array.isArray(messages) || messages.length === 0) return 'Conversación vacía.';
  if (messages.length > MAX_MENSAJES) return 'La conversación llegó a su largo máximo. Puedes empezar una nueva.';
  let total = 0;
  for (const m of messages) {
    if (!m || !['user', 'assistant'].includes(m.role) || typeof m.content !== 'string') {
      return 'Formato de mensaje inválido.';
    }
    if (m.content.length > MAX_CHARS_MENSAJE) return 'Un mensaje es demasiado largo.';
    total += m.content.length;
  }
  if (total > MAX_CHARS_TOTAL) return 'La conversación es demasiado larga. Puedes empezar una nueva.';
  if (messages[messages.length - 1].role !== 'user') return 'El último mensaje debe ser tuyo.';
  return null;
}

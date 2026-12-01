import { Fragment, useEffect, useRef, useState } from 'react';

const SESIONES = {
  A: {
    etiqueta: 'Sesión 1',
    titulo: 'Mirar hacia adentro',
    descripcion: 'Después de tu trayectoria y tu mapa de lo que te mueve.',
    hojas: 'tu trayectoria y tu mapa de lo que te mueve (y tu autoevaluación, si la hiciste)',
  },
  B: {
    etiqueta: 'Sesión 2',
    titulo: 'Mirar hacia afuera',
    descripcion: 'Después de tus escenarios de futuro: continuidad, evolución, reinvención.',
    hojas: 'tu capital profesional y tus posibles futuros (los tres escenarios)',
  },
};

// Lo que muestra la tarjeta "Lo que vas construyendo" en cada sesión (mismo orden que en api/_prompt.js).
const CAMPOS = {
  A: [
    ['claro', 'Lo que hoy parece más claro'],
    ['entender', 'Lo que todavía necesito entender de mí'],
    ['mundo', 'Lo que necesito descubrir del mundo'],
    ['exploracion', 'Una exploración que vale la pena hacer'],
    ['conversacion', 'Una conversación que podría ser valiosa'],
  ],
  B: [
    ['alineado', 'Lo que está alineado'],
    ['capital', 'Capital que podría usar de otra manera'],
    ['combinacion', 'Una combinación con potencial'],
    ['tension', 'Una tensión importante'],
    ['comprobar', 'Lo que necesito comprobar'],
    ['experimentos', 'Mis experimentos (próximos 3 meses)'],
    ['brujula', 'Mi pregunta brújula'],
  ],
};

// Pasos de la barra, según la pauta de Vero (deben coincidir con "PASOS DE LA BARRA" en api/_prompt.js).
const PASOS = {
  A: ['Primera lectura', 'Conversemos', 'Lo que necesito explorar'],
  B: ['Cruce', 'Conversemos', 'Experimentos', 'Pregunta brújula'],
};

const vacio = (v) => (Array.isArray(v) ? !v.some((x) => String(x).trim()) : !String(v || '').trim());
const tieneAlgo = (modulo, t) => !!t && CAMPOS[modulo].some(([k]) => !vacio(t[k]));

function tarjetaTexto(modulo, t) {
  if (!tieneAlgo(modulo, t)) return '';
  return CAMPOS[modulo]
    .filter(([k]) => !vacio(t[k]))
    .map(([k, etq]) => {
      const v = t[k];
      return Array.isArray(v) ? `${etq}:\n${v.filter((x) => String(x).trim()).map((x) => `• ${x}`).join('\n')}` : `${etq}: ${v}`;
    })
    .join('\n');
}

// Memoria entre sesiones: la tarjeta de la sesión 1 se guarda SOLO en este celular (localStorage),
// para retomarla en la sesión 2. Nunca se envía a un servidor salvo como parte de la conversación.
const CLAVE_S1 = 'cosude-tarjeta-sesion-1';
function leerSesion1() {
  try {
    const d = JSON.parse(localStorage.getItem(CLAVE_S1));
    return tieneAlgo('A', d?.tarjeta) ? { texto: tarjetaTexto('A', d.tarjeta), origen: 'celular' } : null;
  } catch { return null; }
}

// Plan B si el celular no la guardó: la persona sube el archivo que descargó al cerrar la sesión 1.
// Se lee en el navegador; se usa la parte "LO QUE CONSTRUÍ" o, si no está, el último mensaje del acompañante.
async function leerArchivoSesion1(file) {
  if (/sesion-2/i.test(file.name)) throw new Error('Ese archivo es de la sesión 2. Busca el de la sesión 1 (mi-reflexion-sesion-1).');
  if (file.size > 300000) throw new Error('Ese archivo es demasiado grande. Busca el que descargaste de la sesión 1.');
  const t = (await file.text()).replace(/\r/g, '');
  let texto = '';
  const m = t.match(/LO QUE CONSTRUÍ\s*\n([\s\S]*?)\n=+/);
  if (m) texto = m[1].trim();
  else {
    const bloques = t.split(/\n-{3,}\n/).map((b) => b.trim()).filter((b) => b.startsWith('Acompañante:'));
    if (bloques.length) texto = bloques[bloques.length - 1].replace(/^Acompañante:\s*/, '').trim();
  }
  if (!texto) throw new Error('No encontramos tu tarjeta en ese archivo. Revisa que sea el que descargaste en la sesión 1.');
  return { texto: texto.slice(0, 3000), origen: 'archivo' };
}
function guardarSesion1(tarjeta) {
  try { localStorage.setItem(CLAVE_S1, JSON.stringify({ tarjeta, fecha: new Date().toISOString() })); } catch { /* sin almacenamiento */ }
}
function borrarSesion1() {
  try { localStorage.removeItem(CLAVE_S1); } catch { /* sin almacenamiento */ }
}

// Lo envía el botón "Cerrar conversación" cuando el facilitador indica que terminó el tiempo.
const MENSAJE_CIERRE = 'Se nos acabó el tiempo. Ayúdame a cerrar: ¿con qué me quedo de lo que escribí y conversamos?';
const MAX_FOTOS = 4;

// Por si el modelo usa formato Markdown: viñetas "* " o "- " pasan a "• " y se quitan los ** de negrita.
const limpiar = (t) => t.replace(/^[ \t]*[*-][ \t]+/gm, '• ').replace(/\*\*(.+?)\*\*/g, '$1').replace(/^#+[ \t]*/gm, '');

const nuevoId = () =>
  (crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`);

export default function App() {
  const [vioIntro, setVioIntro] = useState(false);
  const [modulo, setModulo] = useState(null);
  const [messages, setMessages] = useState([]);
  const [fotos, setFotos] = useState([]);
  const [tarjeta, setTarjeta] = useState(null);
  const [paso, setPaso] = useState(1);
  const [conversacion, setConversacion] = useState(nuevoId);

  const reiniciar = () => {
    if (messages.length && !confirm('Se borrará esta conversación de la pantalla. ¿Continuar?')) return;
    setMessages([]);
    setFotos([]);
    setTarjeta(null);
    setPaso(1);
    setModulo(null);
    setConversacion(nuevoId());
  };

  // Aviso si la persona intenta cerrar o recargar la pestaña en medio de la conversación.
  useEffect(() => {
    if (!messages.length) return;
    const h = (e) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [messages.length]);

  useEffect(() => { window.scrollTo(0, 0); }, [vioIntro, modulo]);

  let contenido;
  if (!vioIntro) contenido = <ComoFunciona onSeguir={() => setVioIntro(true)} />;
  else if (!modulo) contenido = <Inicio onElegir={setModulo} onAyuda={() => setVioIntro(false)} />;
  else if (messages.length === 0) {
    contenido = (
      <Hojas modulo={modulo} conversacion={conversacion} onVolver={() => setModulo(null)}
        onEnviar={(texto, urls) => { setFotos(urls); setMessages([{ role: 'user', content: texto }]); }} />
    );
  } else {
    contenido = (
      <Chat modulo={modulo} conversacion={conversacion} fotos={fotos}
        messages={messages} setMessages={setMessages} onNueva={reiniciar}
        tarjeta={tarjeta} setTarjeta={setTarjeta} paso={paso} setPaso={setPaso} />
    );
  }

  return (
    <div className="app">
      <header className="top">
        <button className="marca" onClick={reiniciar} aria-label="Volver al inicio">
          Adapsys<span className="cursor">_</span>
        </button>
        {modulo && (
          <span className="chip">
            {SESIONES[modulo].etiqueta}<span className="chip-tit"> · {SESIONES[modulo].titulo}</span>
          </span>
        )}
      </header>

      <main className="main">{contenido}</main>

      <footer className="pie">
        Tus fotos y la conversación no se guardan. Solo tu tarjeta de la sesión 1 queda en este celular, para retomarla en la sesión 2.
      </footer>
    </div>
  );
}

function ComoFunciona({ onSeguir }) {
  const pasos = [
    ['Elige tu sesión', 'La 1 o la 2, según el ejercicio que acabas de hacer en papel.'],
    ['Saca una foto a tus hojas', 'Con tu celular, una foto por hoja. Si prefieres, también puedes escribirlas.'],
    ['Conversa', 'Primero te devuelve una lectura de lo que escribiste. Luego te hace una o dos preguntas y termina con lo que te conviene explorar o probar. No te dice qué hacer: te ayuda a pensar.'],
    ['Llévate tu tarjeta', 'Lo importante queda en tu tarjeta. Descárgala: la usarás en la sesión 2. Si el facilitador indica que se acabó el tiempo, toca "Cerrar conversación".'],
  ];
  return (
    <section className="intro">
      <p className="kicker">Sesiones sobre el futuro · COSUDE</p>
      <h1>Cómo funciona<span className="cursor">_</span></h1>
      <p className="lead">
        Un espacio breve para seguir pensando en lo que escribiste a mano. Son cuatro pasos:
      </p>
      <ol className="pasos">
        {pasos.map(([t, d], i) => (
          <li key={t} className="paso">
            <span className="paso-num">{i + 1}</span>
            <span><strong>{t}</strong><br />{d}</span>
          </li>
        ))}
      </ol>
      <div className="privado">
        <strong>Es privado.</strong> Tus fotos y lo que escribes no se guardan en ningún servidor. Al cerrar
        la página, la conversación desaparece. Solo la tarjeta con lo que armaste en la sesión 1 queda guardada
        en tu celular, para retomarla en la sesión 2; puedes borrarla cuando quieras. Si tienes dudas, pregúntale al facilitador.
      </div>
      <button className="btn btn-grande" onClick={onSeguir}>Empezar</button>
    </section>
  );
}

function Inicio({ onElegir, onAyuda }) {
  return (
    <section className="inicio">
      <p className="kicker">Sesiones sobre el futuro · COSUDE</p>
      <h1>¿Qué sesión hiciste hoy?<span className="cursor">_</span></h1>
      <p className="lead">
        Elige la sesión que corresponde a las hojas que escribiste.{' '}
        <button className="link" onClick={onAyuda}>¿Cómo funciona?</button>
      </p>
      <div className="tarjetas">
        {Object.entries(SESIONES).map(([k, s]) => (
          <button key={k} className="tarjeta" onClick={() => onElegir(k)}>
            <span className="tarjeta-etq">{s.etiqueta}</span>
            <span className="tarjeta-tit">{s.titulo}</span>
            <span className="tarjeta-desc">{s.descripcion}</span>
            <span className="tarjeta-cta">Comenzar →</span>
          </button>
        ))}
      </div>
    </section>
  );
}

// Reduce la foto en el navegador (máx. 1600 px, JPEG) para que suba rápido incluso con datos móviles.
async function comprimir(file) {
  const MAX = 1600;
  let fuente;
  try {
    fuente = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    fuente = await new Promise((ok, mal) => {
      const img = new Image();
      img.onload = () => ok(img);
      img.onerror = () => mal(new Error('formato'));
      img.src = URL.createObjectURL(file);
    });
  }
  const escala = Math.min(1, MAX / Math.max(fuente.width, fuente.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(fuente.width * escala);
  canvas.height = Math.round(fuente.height * escala);
  canvas.getContext('2d').drawImage(fuente, 0, 0, canvas.width, canvas.height);
  const url = canvas.toDataURL('image/jpeg', 0.8);
  return { url, mimeType: 'image/jpeg', data: url.split(',')[1] };
}

function Hojas({ modulo, conversacion, onVolver, onEnviar }) {
  const sesion = SESIONES[modulo];
  const [fotos, setFotos] = useState([]);
  const [texto, setTexto] = useState('');
  const [escribir, setEscribir] = useState(false);
  const [estado, setEstado] = useState(''); // '' | 'preparando' | 'leyendo'
  const [error, setError] = useState('');
  const [ayer, setAyer] = useState(() => (modulo === 'B' ? leerSesion1() : null));
  const [usarAyer, setUsarAyer] = useState(true);
  const archivoRef = useRef(null);

  async function subirAyer(e) {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    setError('');
    try { setAyer(await leerArchivoSesion1(f)); setUsarAyer(true); } catch (err) { setError(err.message); }
  }
  const inputRef = useRef(null);

  const hayTexto = texto.trim().length >= 40;
  const listo = (fotos.length > 0 || hayTexto) && !estado;

  async function agregar(e) {
    const archivos = [...e.target.files].slice(0, MAX_FOTOS - fotos.length);
    e.target.value = '';
    if (!archivos.length) return;
    setError('');
    setEstado('preparando');
    try {
      const nuevas = await Promise.all(archivos.map(comprimir));
      setFotos((f) => [...f, ...nuevas].slice(0, MAX_FOTOS));
    } catch {
      setError('No pudimos abrir esa imagen. Prueba sacando la foto de nuevo.');
    } finally {
      setEstado('');
    }
  }

  async function comenzar() {
    setError('');
    let leido = '';
    if (fotos.length) {
      setEstado('leyendo');
      try {
        const r = await fetch('/api/leer', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            modulo, conversacion,
            imagenes: fotos.map(({ mimeType, data }) => ({ mimeType, data })),
          }),
        });
        const d = await r.json().catch(() => ({}));
        if (!r.ok || !d.texto) throw new Error(d.error || 'No pudimos leer las fotos.');
        leido = d.texto;
      } catch (e) {
        setError(e.message || 'Problema de conexión.');
        setEstado('');
        return;
      }
    }
    const partes = [];
    if (leido) partes.push(`(Transcrito de fotos de mis hojas; puede haber palabras marcadas como [ilegible].)\n\n${leido}`);
    if (hayTexto) partes.push(texto.trim());
    if (ayer && usarAyer) partes.push(`Lo que me llevé de la sesión 1 (mi tarjeta de ayer):\n${ayer.texto}`);
    onEnviar(`Estas son mis hojas:\n\n${partes.join('\n\n')}`, fotos.map((f) => f.url));
  }

  return (
    <section className="hojas">
      <button className="link" onClick={onVolver} disabled={!!estado}>← Cambiar sesión</button>
      <h2>Tus hojas</h2>
      <p className="lead">
        Saca una foto a cada hoja: {sesion.hojas}. Que se vea la hoja completa y con buena luz.
      </p>

      {ayer && (
        <div className="ayer">
          <strong>Lo que te llevaste de la sesión 1</strong>
          <div className="ayer-texto">{ayer.texto}</div>
          <label className="ayer-usar">
            <input type="checkbox" checked={usarAyer} onChange={(e) => setUsarAyer(e.target.checked)} disabled={!!estado} />
            {' '}Usarlo en esta conversación
          </label>
          <button className="link" disabled={!!estado}
            onClick={() => { if (ayer.origen === 'celular') borrarSesion1(); setAyer(null); }}>
            {ayer.origen === 'celular' ? 'Borrar de este celular' : 'Quitar'}
          </button>
        </div>
      )}
      {modulo === 'B' && !ayer && (
        <div className="ayer ayer-subir">
          <span>¿Descargaste tu tarjeta en la sesión 1? Súbela y la conversación partirá desde ahí.</span>
          <input ref={archivoRef} type="file" accept=".txt,text/plain" hidden onChange={subirAyer} />
          <button className="btn-secundario" disabled={!!estado} onClick={() => archivoRef.current?.click()}>
            📄  Subir mi tarjeta de la sesión 1
          </button>
        </div>
      )}

      <input ref={inputRef} type="file" accept="image/*" multiple hidden onChange={agregar} />

      {fotos.length > 0 && (
        <div className="fotos">
          {fotos.map((f, i) => (
            <figure key={f.url.slice(-32) + i} className="foto">
              <img src={f.url} alt={`Hoja ${i + 1}`} />
              <figcaption>Hoja {i + 1}</figcaption>
              {!estado && (
                <button className="quitar" aria-label={`Quitar hoja ${i + 1}`}
                  onClick={() => setFotos(fotos.filter((_, j) => j !== i))}>×</button>
              )}
            </figure>
          ))}
        </div>
      )}

      {fotos.length < MAX_FOTOS && (
        <button className={fotos.length ? 'btn-secundario' : 'btn btn-grande btn-camara'}
          onClick={() => inputRef.current?.click()} disabled={!!estado}>
          {estado === 'preparando' ? 'Preparando foto…' : fotos.length ? '+ Agregar otra hoja' : '📷  Sacar foto de mis hojas'}
        </button>
      )}

      {!escribir ? (
        <p className="nota alt">
          ¿Prefieres escribir?{' '}
          <button className="link" onClick={() => setEscribir(true)} disabled={!!estado}>Escribir mis hojas</button>
        </p>
      ) : (
        <textarea
          className="area"
          value={texto}
          onChange={(e) => setTexto(e.target.value)}
          placeholder={fotos.length ? 'Si quieres, agrega aquí algo más…' : 'Escribe o pega aquí lo que anotaste en tus hojas…'}
          disabled={!!estado}
          autoFocus
        />
      )}

      {error && <div className="error">{error}</div>}

      <div className="acciones">
        <span className="nota">
          {estado === 'leyendo' ? 'Leyendo tus hojas… puede tardar unos segundos.'
            : listo ? 'Cuando estés listo/a, comienza.'
            : 'Saca al menos una foto (o escribe unas líneas) para comenzar.'}
        </span>
        <button className="btn" disabled={!listo} onClick={comenzar}>
          {estado === 'leyendo' ? 'Leyendo…' : 'Comenzar conversación'}
        </button>
      </div>
    </section>
  );
}

function Chat({ modulo, conversacion, fotos, messages, setMessages, onNueva, tarjeta, setTarjeta, paso, setPaso }) {
  const [input, setInput] = useState('');
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState('');
  const finRef = useRef(null);
  const ultimoRef = useRef(null);
  const enVuelo = useRef(false);
  // Índice del mensaje con que se llegó al último paso (o al cierre): bajo él se muestra la tarjeta completa.
  const [finalIdx, setFinalIdx] = useState(null);
  const pendiente = messages[messages.length - 1]?.role === 'user';

  // Pide respuesta cada vez que el último mensaje es de la persona.
  useEffect(() => {
    if (!pendiente || cargando || error) return;
    pedir(messages);
  }, [messages, pendiente]); // eslint-disable-line react-hooks/exhaustive-deps

  // Al llegar una respuesta, se muestra desde su comienzo (los mensajes de cierre son largos);
  // mientras se espera o si hay error, se baja al final.
  useEffect(() => {
    const ultimo = messages[messages.length - 1];
    if (ultimo?.role === 'assistant' && !cargando && !error) {
      ultimoRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else {
      finRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, cargando, error]);

  async function pedir(historial) {
    if (enVuelo.current) return;
    enVuelo.current = true;
    setCargando(true);
    setError('');
    try {
      const r = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ modulo, conversacion, messages: historial }),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok || !data.reply) throw new Error(data.error || 'No pudimos obtener respuesta.');
      setMessages([...historial, { role: 'assistant', content: data.reply }]);
      if (data.paso) setPaso((p) => Math.max(p, data.paso));
      const esFinal = (data.paso || 0) >= PASOS[modulo].length || historial[historial.length - 1]?.content === MENSAJE_CIERRE;
      if (esFinal) setFinalIdx((f) => (f ?? historial.length));
      if (tieneAlgo(modulo, data.tarjeta)) {
        setTarjeta(data.tarjeta);
        if (modulo === 'A') guardarSesion1(data.tarjeta);
      }
    } catch (e) {
      setError(e.message || 'Problema de conexión.');
    } finally {
      enVuelo.current = false;
      setCargando(false);
    }
  }

  function enviar(texto) {
    const t = texto.trim();
    if (!t || cargando || pendiente) return;
    setInput('');
    setMessages([...messages, { role: 'user', content: t }]);
  }

  function descargar() {
    const chat = messages
      .map((m) => `${m.role === 'user' ? 'Yo' : 'Acompañante'}:\n${m.content}`)
      .join('\n\n---\n\n');
    const t = tarjetaTexto(modulo, tarjeta);
    const txt = t ? `LO QUE CONSTRUÍ\n\n${t}\n\n==========\n\nLA CONVERSACIÓN\n\n${chat}` : chat;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([txt], { type: 'text/plain;charset=utf-8' }));
    a.download = `mi-reflexion-sesion-${modulo === 'A' ? '1' : '2'}.txt`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  const cerrada = messages.some((m) => m.role === 'user' && m.content === MENSAJE_CIERRE);

  return (
    <section className="chat">
      {!cerrada && <Tarjeta modulo={modulo} tarjeta={tarjeta} paso={paso} fija />}
      <div className="mensajes">
        {messages.map((m, i) => (
          <Fragment key={i}>
            <div className={`msg ${m.role}`} ref={i === messages.length - 1 ? ultimoRef : undefined}>
              {i === 0 ? <Plegable texto={m.content} fotos={fotos} /> : limpiar(m.content)}
            </div>
            {i === finalIdx && <Tarjeta modulo={modulo} tarjeta={tarjeta} />}
          </Fragment>
        ))}
        {cargando && <div className="msg assistant pensando"><span /><span /><span /></div>}
        {error && (
          <div className="error">
            {error}
            <button className="link" onClick={() => pedir(messages)}>Reintentar</button>
          </div>
        )}
        <div ref={finRef} />
      </div>

      <form className="entrada" onSubmit={(e) => { e.preventDefault(); enviar(input); }}>
        <textarea
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); enviar(input); }
          }}
          placeholder="Escribe tu respuesta…"
          rows={2}
          disabled={cargando || pendiente}
        />
        <button className="btn" disabled={!input.trim() || cargando || pendiente}>Enviar</button>
      </form>

      <div className="herramientas">
        {!cerrada && (
          <button className="btn-cerrar" disabled={cargando || pendiente} onClick={() => enviar(MENSAJE_CIERRE)}>
            Cerrar conversación
          </button>
        )}
        <button className="link" onClick={descargar}>
          {modulo === 'A' ? 'Descargar mi tarjeta (la usarás en la sesión 2)' : 'Descargar mi tarjeta y conversación'}
        </button>
        <button className="link" onClick={onNueva}>Terminar y borrar</button>
      </div>
    </section>
  );
}

function Plegable({ texto, fotos }) {
  const [abierto, setAbierto] = useState(false);
  return (
    <div>
      <button className="link claro" onClick={() => setAbierto(!abierto)}>
        {abierto ? 'Ocultar mis hojas' : 'Mis hojas (ver)'}
      </button>
      {abierto && (
        <>
          {fotos.length > 0 && (
            <div className="fotos mini">
              {fotos.map((u, i) => <img key={i} src={u} alt={`Hoja ${i + 1}`} />)}
            </div>
          )}
          <div className="hojas-texto">{texto.replace(/^Estas son mis hojas:\n\n/, '')}</div>
        </>
      )}
    </div>
  );
}

// "Lo que vas construyendo": arriba del chat (plegable) y, al cerrar, completa al final.
function Tarjeta({ modulo, tarjeta, paso, fija }) {
  const [abierta, setAbierta] = useState(false);
  const [nueva, setNueva] = useState(false);
  const firma = JSON.stringify(tarjeta);
  const primera = useRef(true);

  useEffect(() => {
    if (primera.current) { primera.current = false; return; }
    if (!tieneAlgo(modulo, tarjeta)) return;
    setNueva(true);
    const id = setTimeout(() => setNueva(false), 2500);
    return () => clearTimeout(id);
  }, [firma]); // eslint-disable-line react-hooks/exhaustive-deps

  const hay = tieneAlgo(modulo, tarjeta);
  const filas = hay ? CAMPOS[modulo].filter(([k]) => !vacio(tarjeta[k])) : [];
  const cuerpo = (
    <div className="tarjeta-cuerpo">
      {!hay && <p className="nota">Aquí irá apareciendo lo que vas armando en la conversación.</p>}
      {filas.map(([k, etq]) => (
        <div key={k} className="campo">
          <span className="campo-etq">{etq}</span>
          {Array.isArray(tarjeta[k])
            ? <ul>{tarjeta[k].filter((x) => String(x).trim()).map((x, i) => <li key={i}>{x}</li>)}</ul>
            : <span className="campo-val">{tarjeta[k]}</span>}
        </div>
      ))}
    </div>
  );

  if (!fija) {
    if (!hay) return null;
    return (
      <div className="construyendo final">
        <div className="construyendo-tit">Lo que construiste</div>
        {cuerpo}
      </div>
    );
  }
  return (
    <div className={`construyendo fija${nueva ? ' nueva' : ''}`}>
      <ol className="ruta" aria-label="Recorrido de la conversación">
        {PASOS[modulo].map((t, i) => (
          <li key={t} className={i + 1 < paso ? 'hecho' : i + 1 === paso ? 'actual' : ''}
            aria-current={i + 1 === paso ? 'step' : undefined}>
            <span className="ruta-num">{i + 1 < paso ? '✓' : i + 1}</span>{t}
          </li>
        ))}
      </ol>
      <button className="construyendo-tit" onClick={() => setAbierta(!abierta)} aria-expanded={abierta}>
        <span>Lo que vas construyendo{hay ? ` (${filas.length}/${CAMPOS[modulo].length})` : ''}</span>
        {nueva && <span className="punto">actualizado</span>}
        <span className="flecha">{abierta ? '▲' : '▼'}</span>
      </button>
      {abierta && cuerpo}
    </div>
  );
}

import { Component, useEffect, useRef, useState } from 'react'

async function api(path, { method = 'GET', body, token } = {}) {
  const isForm = body instanceof FormData
  const res = await fetch('/api' + path, {
    method,
    headers: {
      ...(body && !isForm ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
    },
    body: body ? (isForm ? body : JSON.stringify(body)) : undefined,
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.detail || 'Что-то пошло не так')
  return data
}

// загрузка видео с прогрессом
function uploadVideo(file, token, onProgress) {
  return new Promise((res, rej) => {
    const x = new XMLHttpRequest(), fd = new FormData(); fd.append('file', file)
    x.open('POST', '/api/upload'); x.setRequestHeader('Authorization', 'Bearer ' + token)
    x.upload.onprogress = e => e.lengthComputable && onProgress(Math.round(e.loaded / e.total * 100))
    x.onload = () => {
      let d = {}; try { d = JSON.parse(x.responseText) } catch {}
      x.status < 300 ? res(d) : rej(new Error(d.detail || 'Ошибка загрузки'))
    }
    x.onerror = () => rej(new Error('Связь оборвалась во время загрузки. Попробуйте файл поменьше.'))
    x.send(fd)
  })
}

const fmtTime = s => { s = Math.max(0, Math.floor(s || 0)); const m = Math.floor(s / 60); return `${m}:${String(s % 60).padStart(2, '0')}` }
const fmt = ts => new Date(ts * 1000).toLocaleString('ru', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
const letter = u => (u.display || u.username || '?').replace('@', '')[0]?.toUpperCase()
const Avatar = ({ user, size = 40 }) => user.avatar
  ? <img className="avatar" src={user.avatar} alt="" style={{ width: size, height: size }} />
  : <div className="avatar" style={{ width: size, height: size, fontSize: size * 0.42 }}>{letter(user)}</div>

// картинка -> квадрат 256x256 JPEG (≈20 КБ), чтобы фото легко хранилось в базе
function toAvatar(file) {
  return new Promise((res, rej) => {
    const img = new Image(), url = URL.createObjectURL(file)
    img.onload = () => {
      const S = 256, c = document.createElement('canvas'); c.width = c.height = S
      const m = Math.min(img.width, img.height)
      c.getContext('2d').drawImage(img, (img.width - m) / 2, (img.height - m) / 2, m, m, 0, 0, S, S)
      URL.revokeObjectURL(url); res(c.toDataURL('image/jpeg', 0.85))
    }
    img.onerror = () => rej(new Error('Не удалось открыть картинку. Попробуйте JPG или PNG.'))
    img.src = url
  })
}

// ---------- YouTube-плеер (IFrame API) ----------
let ytPromise
const loadYT = () => (ytPromise ||= new Promise(res => {
  if (window.YT?.Player) return res(window.YT)
  const sc = document.createElement('script'); sc.src = 'https://www.youtube.com/iframe_api'; document.head.appendChild(sc)
  window.onYouTubeIframeAPIReady = () => res(window.YT)
}))
const ytId = url => url.match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?v=|embed\/|shorts\/))([\w-]{11})/)?.[1]

function YouTube({ id, startAt, ctl, volRef, onReady, onLocal }) {
  const box = useRef()
  useEffect(() => {
    let p, timer, dead = false, last = 0, lastT = 0
    loadYT().then(YT => {
      if (dead) return
      const el = document.createElement('div'); box.current.appendChild(el)
      p = new YT.Player(el, {
        // controls всегда скрыты — и для зрителя, и для админа (у админа своя панель под плеером),
        // поэтому смена роли больше никогда не пересоздаёт плеер и не сбрасывает время просмотра
        videoId: id, width: '100%', height: '100%',
        playerVars: { controls: 0, disablekb: 1, rel: 0, playsinline: 1, modestbranding: 1, start: Math.floor(startAt || 0) },
        events: {
          onReady: () => {
            ctl.current = {
              time: () => p.getCurrentTime(), duration: () => p.getDuration() || 0,
              playing: () => p.getPlayerState() === 1,
              seek: t => { last = t; lastT = Date.now(); p.seekTo(t, true) },
              play: () => p.playVideo(), pause: () => p.pauseVideo(), volume: v => p.setVolume(v * 100),
            }
            ctl.current.volume(volRef.current)
            last = p.getCurrentTime() || 0; lastT = Date.now()
            onReady()
          },
          onStateChange: e => { if (e.data === 1 || e.data === 2) onLocal(e.data) },
        },
      })
      // перемотка на паузе не даёт события — ловим скачок времени
      timer = setInterval(() => {
        if (!ctl.current || !lastT) return
        const t = p.getCurrentTime?.() ?? 0, dt = (Date.now() - lastT) / 1000
        const expected = last + (p.getPlayerState?.() === 1 ? dt : 0)
        if (Math.abs(t - expected) > 1.5) onLocal()
        last = t; lastT = Date.now()
      }, 1000)
    }).catch(() => {})
    return () => { dead = true; clearInterval(timer); try { p?.destroy?.() } catch {} ctl.current = null }
  }, [id])
  return <div ref={box} className="yt" />
}

// ---------- Курсор-кружок ----------
function Cursor() {
  const ring = useRef(), dot = useRef()
  useEffect(() => {
    let x = 0, y = 0, rx = 0, ry = 0, raf
    const move = e => {
      x = e.clientX; y = e.clientY
      ring.current.style.opacity = dot.current.style.opacity = 1
      dot.current.style.transform = `translate(${x}px,${y}px)`
      ring.current.classList.toggle('big', !!e.target.closest?.('button,input,label,video,audio,.clickable'))
    }
    const loop = () => {
      rx += (x - rx) * 0.16; ry += (y - ry) * 0.16
      ring.current.style.transform = `translate(${rx}px,${ry}px)`
      raf = requestAnimationFrame(loop)
    }
    window.addEventListener('mousemove', move); loop()
    return () => { window.removeEventListener('mousemove', move); cancelAnimationFrame(raf) }
  }, [])
  return <><div ref={ring} className="ring"><i /></div><div ref={dot} className="dot" /></>
}

// ---------- Вход / регистрация ----------
function Auth({ onAuth }) {
  const [mode, setMode] = useState('login')
  const [f, setF] = useState({ username: '', display: '', password: '' })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const set = k => e => setF({ ...f, [k]: e.target.value })

  async function submit(e) {
    e.preventDefault(); setBusy(true); setError('')
    try { const d = await api('/' + mode, { method: 'POST', body: f }); onAuth(d.token, d.user) }
    catch (err) { setError(err.message) }
    setBusy(false)
  }

  return (
    <div className="center">
      <form className="glass auth" onSubmit={submit}>
        <h1>WatchParty</h1>
        <p className="muted">Смотрите видео с друзьями — всё синхронно.</p>
        <div className="tabs">
          <button type="button" className={mode === 'login' ? 'on' : ''} onClick={() => setMode('login')}>Вход</button>
          <button type="button" className={mode === 'register' ? 'on' : ''} onClick={() => setMode('register')}>Регистрация</button>
        </div>
        <input placeholder="@юзернейм" value={f.username} onChange={set('username')} autoFocus />
        {mode === 'register' && <input placeholder="Имя (как вас увидят друзья)" value={f.display} onChange={set('display')} />}
        <input type="password" placeholder="Пароль (от 6 символов)" value={f.password} onChange={set('password')} />
        {error && <div className="error">{error}</div>}
        <button disabled={busy}>{mode === 'login' ? 'Войти' : 'Создать аккаунт'}</button>
      </form>
    </div>
  )
}

// ---------- Окно «Добавить видео»: рекомендации / поиск YouTube / ссылка / файл ----------
const CATS = [['', 'Популярное'], ['1', 'Фильмы и анимация'], ['24', 'Развлечения'], ['23', 'Комедии'], ['10', 'Музыка'], ['20', 'Игры']]

function VideoPicker({ token, onPick, onClose }) {
  const [tab, setTab] = useState('browse')
  const [cat, setCat] = useState('')
  const [q, setQ] = useState('')
  const [mode, setMode] = useState('trend')   // trend | search
  const [feed, setFeed] = useState(null)
  const [found, setFound] = useState(null)
  const [link, setLink] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const [pct, setPct] = useState(0)

  useEffect(() => {
    setFeed(null); setError('')
    api('/trending?cat=' + cat, { token }).then(setFeed).catch(err => { setError(err.message); setFeed([]) })
  }, [cat])

  const run = async (label, fn) => {
    setError(''); setBusy(label)
    try { await onPick(await fn()) } catch (err) { setError(err.message); setBusy('') }
  }

  async function search(e) {
    e.preventDefault(); setError(''); setBusy('search'); setMode('search'); setFound(null)
    try { setFound(await api('/search?q=' + encodeURIComponent(q), { token })) }
    catch (err) { setError(err.message); setFound([]) }
    setBusy('')
  }

  const list = mode === 'search' ? found : feed
  const grid = (
    <div className="results">
      {list?.map(r => (
        <div key={r.id} className="clickable result" onClick={() => !busy && run(r.id, async () => ({ video: 'yt:' + r.id, title: r.title }))}>
          <img src={r.thumb} alt="" loading="lazy" />
          <span>{busy === r.id ? 'Открываем…' : r.title}<em>{r.channel}</em></span>
        </div>
      ))}
    </div>
  )

  return (
    <div className="overlay" onMouseDown={e => e.target === e.currentTarget && onClose()}>
      <div className="glass modal">
        <div className="row"><h2>Добавить видео</h2><button className="ghost sm" onClick={onClose}>Закрыть</button></div>
        <div className="tabs">
          {[['browse', 'Рекомендации и поиск'], ['link', 'Ссылка'], ['file', 'С устройства']].map(([k, n]) =>
            <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{n}</button>)}
        </div>
        {error && <div className="error">{error}</div>}

        {tab === 'browse' && <>
          <form className="row" onSubmit={search}>
            <input placeholder="Найти на YouTube…" value={q} onChange={e => setQ(e.target.value)} />
            <button disabled={!q.trim() || busy === 'search'}>Найти</button>
          </form>
          <div className="chips">
            {CATS.map(([id, name]) =>
              <button key={id} type="button" className={'sm' + (mode === 'trend' && cat === id ? '' : ' ghost')}
                      onClick={() => { setMode('trend'); setCat(id) }}>{name}</button>)}
          </div>
          <p className="muted small">{mode === 'search' ? `Результаты по запросу «${q}»` : 'Сейчас в тренде'}</p>
          {list === null && <p className="muted">Загружаем…</p>}
          {list && !list.length && !error && <p className="muted">Ничего не нашлось.</p>}
          {grid}
        </>}

        {tab === 'link' && <>
          <input placeholder="Ссылка на YouTube или на файл .mp4" value={link} onChange={e => setLink(e.target.value)} autoFocus />
          <p className="muted small">Подойдёт ссылка на YouTube или прямая ссылка на файл .mp4 / .webm.</p>
          <button disabled={!link.trim() || busy} onClick={() => run('link', async () => { const id = ytId(link); return id ? { video: 'yt:' + id, title: 'YouTube · ' + id } : { video: link.trim(), title: link.trim().split('/').pop().slice(0, 80) } })}>Добавить</button>
        </>}

        {tab === 'file' && <>
          <label className="drop clickable">
            {busy === 'file' ? (pct < 100 ? `Загружаем файл… ${pct}%` : 'Почти готово…') : 'Выбрать видеофайл на устройстве'}
            {busy === 'file' && <i className="bar" style={{ width: pct + '%' }} />}
            <input type="file" accept="video/*" hidden disabled={!!busy} onChange={e => {
              const file = e.target.files[0]; e.target.value = ''; if (!file) return
              run('file', async () => {
                setPct(0)
                const { url } = await uploadVideo(file, token, setPct)
                return { video: url, title: file.name }
              })
            }} />
          </label>
          <p className="muted small">Лучше всего формат .mp4. Скорость загрузки зависит от вашего интернета: не закрывайте окно, пока идёт процент.</p>
        </>}
      </div>
    </div>
  )
}

// ---------- Верхняя панель ----------
function TopBar({ token, user, go }) {
  const [n, setN] = useState(0)
  useEffect(() => { api('/friends', { token }).then(d => setN(d.incoming.length)).catch(() => {}) }, [token])
  return (
    <header className="top">
      <b className="logo clickable" onClick={() => go({ name: 'home' })}>WatchParty</b>
      <span className="grow" />
      <button className="ghost" onClick={() => go({ name: 'friends' })}>Друзья{n > 0 && <span className="count">{n}</span>}</button>
      <button className="ghost profilebtn" onClick={() => go({ name: 'profile' })}>
        <Avatar user={user} size={28} /> {user.display}
      </button>
    </header>
  )
}

// ---------- Главная ----------
function Home({ token, user, go }) {
  const [pin, setPin] = useState('')
  const [picker, setPicker] = useState(false)
  const [error, setError] = useState('')

  async function join(e) {
    e.preventDefault(); setError('')
    try { await api('/rooms/' + pin, { token }); go({ name: 'room', pin }) } catch (err) { setError(err.message) }
  }
  async function create(v) {
    const { pin } = await api('/rooms', { method: 'POST', body: v, token }); go({ name: 'room', pin })
  }

  return (
    <div className="page">
      <TopBar token={token} user={user} go={go} />
      <div className="hero">
        <h1>Что смотрим сегодня?</h1>
        <p className="muted">Найдите видео, создайте комнату и позовите друзей по PIN-коду.</p>
        <button className="big-btn" onClick={() => setPicker(true)}>+ Добавить видео</button>
      </div>
      {error && <div className="error narrow">{error}</div>}
      <form className="glass join" onSubmit={join}>
        <div><h2>Есть PIN?</h2><p className="muted small">Введите код комнаты, который прислал друг.</p></div>
        <input className="pin" placeholder="000000" maxLength={6} inputMode="numeric" value={pin} onChange={e => setPin(e.target.value.replace(/\D/g, ''))} />
        <button disabled={pin.length !== 6}>Войти</button>
      </form>
      {picker && <VideoPicker token={token} onPick={create} onClose={() => setPicker(false)} />}
    </div>
  )
}

// ---------- Друзья ----------
function Friends({ token, user, go }) {
  const [d, setD] = useState(null)
  const [name, setName] = useState('')
  const [msg, setMsg] = useState({ t: '', bad: false })
  const load = () => api('/friends', { token }).then(setD).catch(err => setMsg({ t: err.message, bad: true }))
  useEffect(() => { load(); const i = setInterval(load, 8000); return () => clearInterval(i) }, [])

  const act = async fn => {
    try { const r = await fn(); load(); return r } catch (err) { setMsg({ t: err.message, bad: true }) }
  }
  async function add(e) {
    e.preventDefault()
    const r = await act(() => api('/friends', { method: 'POST', body: { username: name }, token }))
    if (r) { setMsg({ t: r.status === 'accepted' ? 'Вы теперь друзья!' : 'Заявка отправлена', bad: false }); setName('') }
  }
  const post = (id, what) => act(() => api(`/friends/${id}/${what}`, { method: 'POST', token }))
  const remove = id => act(() => api(`/friends/${id}`, { method: 'DELETE', token }))
  const enter = async pin => {
    try { await api('/rooms/' + pin, { token }); go({ name: 'room', pin }) } catch (err) { setMsg({ t: err.message, bad: true }) }
  }

  const Row = ({ p, children }) => (
    <div className="person">
      <Avatar user={p} size={40} />
      <div className="grow" style={{ minWidth: 0 }}>
        <b>{p.display}</b> <span className="muted small">{p.username}</span>
        {p.pin !== undefined && <div className="small">{p.pin ? <span className="live">● Сейчас в комнате</span> : <span className="muted">Не в комнате</span>}</div>}
      </div>
      <div className="factions">{children}</div>
    </div>
  )

  return (
    <div className="page">
      <TopBar token={token} user={user} go={go} />
      <div className="profile">
        <div className="stack">
          <form className="glass" onSubmit={add}>
            <h2>Добавить друга</h2>
            <p className="muted small">Введите юзернейм друга, например @alex. Он получит заявку.</p>
            <input placeholder="@юзернейм" value={name} onChange={e => setName(e.target.value)} />
            <button disabled={!name.trim()}>Отправить заявку</button>
          </form>
          {msg.t && <div className={msg.bad ? 'error' : 'ok'}>{msg.t}</div>}
          {d && (d.incoming.length > 0 || d.outgoing.length > 0) && (
            <div className="glass">
              <h2>Заявки</h2>
              {d.incoming.map(p => <Row key={p.id} p={p}>
                <button className="sm" onClick={() => post(p.id, 'accept')}>Принять</button>
                <button className="ghost sm" onClick={() => post(p.id, 'decline')}>Отклонить</button>
              </Row>)}
              {d.outgoing.map(p => <Row key={p.id} p={p}>
                <span className="muted small">Ждём ответа</span>
                <button className="ghost sm" onClick={() => remove(p.id)}>Отменить</button>
              </Row>)}
            </div>
          )}
        </div>
        <div className="glass">
          <h2>Мои друзья{d ? ` · ${d.friends.length}` : ''}</h2>
          {d === null && <p className="muted">Загружаем…</p>}
          {d?.friends.length === 0 && <p className="muted">Пока никого. Добавьте друга по юзернейму.</p>}
          {d?.friends.map(p => <Row key={p.id} p={p}>
            {p.pin && <button className="sm" onClick={() => enter(p.pin)}>Зайти</button>}
            <button className="ghost sm" onClick={() => window.confirm(`Удалить ${p.display} из друзей?`) && remove(p.id)}>Удалить</button>
          </Row>)}
        </div>
      </div>
    </div>
  )
}

// ---------- Профиль + история ----------
function Profile({ token, user, setUser, go, onLogout }) {
  const [display, setDisplay] = useState(user.display)
  const [username, setUsername] = useState(user.username)
  const [msg, setMsg] = useState({ t: '', bad: false })
  const [hist, setHist] = useState(null)

  useEffect(() => { api('/history', { token }).then(setHist).catch(() => setHist([])) }, [token])

  async function save(e) {
    e.preventDefault()
    try {
      const u = await api('/me', { method: 'PATCH', body: { display, username }, token })
      setUser(u); setDisplay(u.display); setUsername(u.username); setMsg({ t: 'Сохранено', bad: false })
    } catch (err) { setMsg({ t: err.message, bad: true }) }
  }
  async function pickPhoto(e) {
    const f = e.target.files[0]; e.target.value = ''
    if (!f) return
    try {
      const avatar = await toAvatar(f)
      setUser(await api('/me', { method: 'PATCH', body: { avatar }, token })); setMsg({ t: 'Фото обновлено', bad: false })
    } catch (err) { setMsg({ t: err.message, bad: true }) }
  }
  async function removePhoto() {
    try { setUser(await api('/me', { method: 'PATCH', body: { avatar: '' }, token })) }
    catch (err) { setMsg({ t: err.message, bad: true }) }
  }
  async function again(h) {
    const { pin } = await api('/rooms', { method: 'POST', body: { video: h.video, title: h.title }, token }); go({ name: 'room', pin })
  }

  return (
    <div className="page">
      <TopBar token={token} user={user} go={go} />
      <div className="profile">
        <form className="glass" onSubmit={save}>
          <div className="who">
            <label className="clickable avatarpick" title="Сменить фото">
              <Avatar user={user} size={72} /><span>Изменить</span>
              <input type="file" accept="image/*" hidden onChange={pickPhoto} />
            </label>
            <div><h2>{user.display}</h2><span className="muted">{user.username}</span></div>
          </div>
          {user.avatar && <button type="button" className="ghost sm" onClick={removePhoto}>Удалить фото</button>}
          <label className="muted small">Имя</label>
          <input value={display} maxLength={30} onChange={e => setDisplay(e.target.value)} />
          <label className="muted small">Юзернейм</label>
          <input value={username} onChange={e => setUsername('@' + e.target.value.replace(/^@+/, ''))} />
          {msg.t && <div className={msg.bad ? 'error' : 'ok'}>{msg.t}</div>}
          <button>Сохранить</button>
          <button type="button" className="ghost" onClick={onLogout}>Выйти из аккаунта</button>
        </form>
        <div className="glass">
          <h2>История просмотра</h2>
          {hist === null && <p className="muted">Загружаем…</p>}
          {hist?.length === 0 && <p className="muted">Пока пусто. Всё, что вы смотрите в комнатах, появится здесь.</p>}
          <div className="hist">
            {hist?.map((h, i) => (
              <div key={i} className="hrow"><div><b>{h.title}</b><div className="muted small">{fmt(h.ts)}</div></div>
                <button className="ghost sm" onClick={() => again(h)}>Смотреть снова</button></div>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}

// ---------- Комната ----------
function Room({ pin, token, me, onLeave }) {
  const [video, setVideo] = useState('')
  const [title, setTitle] = useState('')
  const [people, setPeople] = useState([])
  const [msgs, setMsgs] = useState([])
  const [text, setText] = useState('')
  const [rec, setRec] = useState(false)
  const [tab, setTab] = useState('chat')
  const [picker, setPicker] = useState(false)
  const [toasts, setToasts] = useState([])
  const [conn, setConn] = useState('connecting')
  const [vol, setVol] = useState(1)
  const isAdmin = !!people.find(p => p.id === me.id)?.admin

  const [needsTap, setNeedsTap] = useState(false)
  const [prog, setProg] = useState({ t: 0, d: 0, playing: false })
  const avatars = useRef({})
  const vid = useRef(), ws = useRef(), recorder = useRef(), chatEnd = useRef()
  const ctl = useRef(null), screen = useRef(), localRef = useRef(), volRef = useRef(1)
  const remote = useRef(false), pending = useRef(null), curVideo = useRef('')
  const playingRef = useRef(false)   // реально ли сейчас играет у меня (для автоплея и синка)
  const send = o => ws.current?.readyState === 1 && ws.current.send(JSON.stringify(o))

  const toast = t => {
    const id = Math.random()
    setToasts(x => [...x, { id, t }])
    setTimeout(() => setToasts(x => x.filter(i => i.id !== id)), 3500)
  }

  function apply(m) {
    const c = ctl.current
    if (!c || !m) return
    remote.current = true
    // сперва играем/ставим на паузу, и только потом перематываем — иначе на YouTube
    // перемотка на ещё не запущенном плеере иногда не применяется и время сбрасывается на 0
    if (m.playing) c.play(); else c.pause()
    if (Math.abs(c.time() - m.time) > 0.7) c.seek(m.time)
    setTimeout(() => (remote.current = false), 900)
  }

  useEffect(() => {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws'
    const s = new WebSocket(`${proto}://${location.host}/ws/${pin}?token=${token}`)
    ws.current = s
    s.onopen = () => setConn('ok')
    s.onclose = () => setConn('closed')
    s.onmessage = e => {
      const m = JSON.parse(e.data)
      if (m.type === 'state') {
        pending.current = m; setTitle(m.title)
        if (m.video !== curVideo.current) { curVideo.current = m.video; setVideo(m.video) } else apply(m)
      } else if (m.type === 'users') {
        m.users.forEach(p => { avatars.current[p.id] = p.avatar })
        setPeople(prev => {
          const wasAdmin = !!prev.find(p => p.id === me.id)?.admin
          const nowAdmin = !!m.users.find(p => p.id === me.id)?.admin
          if (!wasAdmin && nowAdmin) setTimeout(() => apply(pending.current), 50)  // стали админом — досинхронизируемся, но плеер не трогаем
          return m.users
        })
      }
      else if (m.type === 'join') toast(`${m.name} подключился к комнате`)
      else if (m.type === 'leave') toast(`${m.name} вышел из комнаты`)
      else setMsgs(x => [...x, m])
    }
    return () => s.close()
  }, [pin, token])

  useEffect(() => { chatEnd.current?.scrollIntoView({ behavior: 'smooth' }) }, [msgs, tab])
  useEffect(() => { volRef.current = vol; ctl.current?.volume(vol) }, [vol, video])

  // если сервер говорит «играет», а у меня по факту до сих пор пауза (браузер блокирует автовоспроизведение
  // со звуком для тех, кто только что зашёл) — показываем кнопку «нажмите, чтобы присоединиться»
  useEffect(() => {
    const i = setInterval(() => setNeedsTap(!!pending.current?.playing && !playingRef.current && !!ctl.current), 1200)
    return () => clearInterval(i)
  }, [video])

  function resync() {
    remote.current = false
    apply(pending.current)
    setNeedsTap(false)
  }

  // полоска прогресса для админа на YouTube (нативная панель там всегда скрыта)
  useEffect(() => {
    if (!isAdmin || !video.startsWith('yt:')) return
    const i = setInterval(() => {
      const c = ctl.current
      if (c) setProg({ t: c.time(), d: c.duration(), playing: c.playing() })
    }, 500)
    return () => clearInterval(i)
  }, [isAdmin, video])

  function ytToggle() {
    const c = ctl.current; if (!c) return
    c.playing() ? c.pause() : c.play()
    setTimeout(local, 150)
  }
  function ytSeek(e) {
    const c = ctl.current; if (!c) return
    c.seek(+e.target.value); setProg(p => ({ ...p, t: +e.target.value }))
    setTimeout(local, 150)
  }

  const local = () => {
    const c = ctl.current
    if (!c) return
    if (remote.current) return
    if (!isAdmin) return apply(pending.current)   // зритель не управляет плеером
    send({ type: 'control', playing: c.playing(), time: c.time() })
  }
  localRef.current = local
  const onPlayMark = () => { playingRef.current = true; local() }
  const onPauseMark = () => { playingRef.current = false; local() }

  function sendChat(e) { e.preventDefault(); if (text.trim()) { send({ type: 'chat', text }); setText('') } }

  async function toggleRecord() {
    if (rec) { recorder.current.stop(); setRec(false); return }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      const chunks = [], r = new MediaRecorder(stream)
      r.ondataavailable = e => chunks.push(e.data)
      r.onstop = () => {
        stream.getTracks().forEach(t => t.stop())
        const fr = new FileReader()
        fr.onload = () => send({ type: 'voice', audio: fr.result })
        fr.readAsDataURL(new Blob(chunks, { type: r.mimeType }))
      }
      r.start(); recorder.current = r; setRec(true)
    } catch { alert('Нет доступа к микрофону. Разрешите его в настройках браузера.') }
  }

  return (
    <div className="room">
      <header className="top">
        <button className="ghost" onClick={onLeave}>← Выйти</button>
        <button className="ghost" onClick={() => navigator.clipboard?.writeText(pin)} title="Скопировать PIN">PIN {pin}</button>
        <span className="muted grow ellip">{conn === 'ok' ? (title || 'Видео не выбрано') : conn === 'connecting' ? 'Подключаемся…' : 'Связь потеряна — обновите страницу'}</span>
        <span className={'badge' + (isAdmin ? ' admin' : '')}>{isAdmin ? 'Админ' : 'Зритель'}</span>
      </header>

      <div className="split">
        <section className="stage">
          <div className="screen" ref={screen}>
            {video
              ? video.startsWith('yt:')
                ? !people.length ? <div className="empty">Загружаем плеер…</div> : <>
                    <YouTube key={video} id={video.slice(3)} startAt={pending.current?.time} ctl={ctl} volRef={volRef}
                             onReady={() => apply(pending.current)}
                             onLocal={st => { if (st !== undefined) playingRef.current = st === 1; localRef.current() }} />
                    {!isAdmin && <div className="block" />}
                  </>
                : <video src={video} controls={isAdmin} playsInline onPlay={onPlayMark} onPause={onPauseMark} onSeeked={local}
                         onLoadedMetadata={() => apply(pending.current)}
                         ref={el => {
                           vid.current = el
                           ctl.current = el ? { time: () => el.currentTime, duration: () => el.duration || 0, playing: () => !el.paused, seek: t => { el.currentTime = t },
                             play: () => el.play().catch(() => {}), pause: () => el.pause(), volume: v => { el.volume = v } } : null
                         }} />
              : <div className="empty">Видео ещё не выбрано.{isAdmin ? '' : ' Его выберет админ комнаты.'}</div>}
            {needsTap && (
              <button className="tap" onClick={resync}>▶ Нажмите, чтобы присоединиться к просмотру</button>
            )}
          </div>
          {isAdmin && video.startsWith('yt:') && (
            <div className="row ytbar">
              <button className="sm" onClick={ytToggle}>{prog.playing ? 'Пауза' : 'Play'}</button>
              <input className="range grow" type="range" min="0" max={Math.max(prog.d, 1)} step="1" value={Math.min(prog.t, prog.d || prog.t)} onChange={ytSeek} />
              <span className="muted small">{fmtTime(prog.t)} / {fmtTime(prog.d)}</span>
            </div>
          )}
          <div className="row">
            {isAdmin
              ? <button onClick={() => setPicker(true)}>{video ? 'Сменить видео' : '+ Добавить видео'}</button>
              : video && <>
                  <span className="muted small">Громкость</span>
                  <input className="range" type="range" min="0" max="1" step="0.05" value={vol} onChange={e => setVol(+e.target.value)} />
                  <button className="ghost sm" onClick={() => { const el = screen.current; (el?.requestFullscreen || el?.webkitRequestFullscreen)?.call(el) || vid.current?.webkitEnterFullscreen?.() }}>На весь экран</button>
                  <span className="muted small grow right">Плеером управляет админ</span>
                </>}
          </div>
        </section>

        <aside className="glass side">
          <div className="tabs">
            <button className={tab === 'chat' ? 'on' : ''} onClick={() => setTab('chat')}>Чат</button>
            <button className={tab === 'people' ? 'on' : ''} onClick={() => setTab('people')}>Люди · {people.length}</button>
          </div>
          <div className={'pane' + (tab === 'chat' ? '' : ' off')}>
            <div className="log">
              {msgs.length === 0 && <p className="muted center-text">Пока тихо. Напишите сообщение или запишите голосовое.</p>}
              {msgs.map((m, i) => (
                <div key={i} className={'msg' + (m.uid === me.id ? ' mine' : '')}>
                  <small className="who-line"><Avatar user={{ display: m.user, avatar: avatars.current[m.uid] }} size={18} />{m.user}</small>
                  {m.type === 'voice' ? <audio controls src={m.audio} /> : <p>{m.text}</p>}
                </div>
              ))}
              <div ref={chatEnd} />
            </div>
            <form className="compose" onSubmit={sendChat}>
              <button type="button" className={'mic' + (rec ? ' rec' : '')} onClick={toggleRecord} title={rec ? 'Остановить и отправить' : 'Записать голосовое'}>{rec ? '■' : '●'}</button>
              <input placeholder={rec ? 'Идёт запись…' : 'Сообщение'} value={text} onChange={e => setText(e.target.value)} />
              <button>Отправить</button>
            </form>
          </div>
          <div className={'pane' + (tab === 'people' ? '' : ' off')}>
            <div className="log">
              {people.map(p => (
                <div key={p.id + p.username} className="person">
                  <Avatar user={{ display: p.name, avatar: p.avatar }} size={34} />
                  <div className="grow"><b>{p.name}</b> <span className="muted small">{p.username}</span></div>
                  <span className={'badge' + (p.admin ? ' admin' : '')}>{p.admin ? 'Админ' : 'Зритель'}</span>
                  {isAdmin && p.id !== me.id && <button className="ghost sm" onClick={() => send({ type: 'role', id: p.id, admin: !p.admin })}>{p.admin ? 'Снять' : 'Сделать админом'}</button>}
                </div>
              ))}
            </div>
          </div>
        </aside>
      </div>

      <div className="toasts">{toasts.map(t => <div key={t.id} className="toast">{t.t}</div>)}</div>
      {picker && <VideoPicker token={token} onClose={() => setPicker(false)}
        onPick={v => { send({ type: 'set_video', ...v }); setPicker(false) }} />}
    </div>
  )
}

class Boundary extends Component {
  state = { err: null }
  static getDerivedStateFromError(err) { return { err } }
  render() {
    if (!this.state.err) return this.props.children
    return (
      <div className="center"><div className="glass auth">
        <h2>Ошибка в приложении</h2>
        <div className="error">{String(this.state.err?.message || this.state.err)}</div>
        <p className="muted small">Сделайте скриншот этого окна и пришлите разработчику.</p>
        <button onClick={() => location.reload()}>Перезагрузить</button>
      </div></div>
    )
  }
}

// ---------- Приложение ----------
export default function App() {
  const [auth, setAuth] = useState(() => JSON.parse(localStorage.getItem('auth2') || 'null'))
  const [view, setView] = useState({ name: 'home' })

  const save = a => { localStorage.setItem('auth2', JSON.stringify(a)); setAuth(a) }
  const onAuth = (token, user) => save({ token, user })
  const logout = () => { localStorage.removeItem('auth2'); setAuth(null); setView({ name: 'home' }) }

  useEffect(() => { // обновляем профиль при старте; если токен протух — выходим
    if (auth) api('/me', { token: auth.token }).then(user => save({ ...auth, user })).catch(logout)
  }, [])

  let page
  if (!auth) page = <Auth onAuth={onAuth} />
  else if (view.name === 'room') page = <Room pin={view.pin} token={auth.token} me={auth.user} onLeave={() => setView({ name: 'home' })} />
  else if (view.name === 'friends') page = <Friends token={auth.token} user={auth.user} go={setView} />
  else if (view.name === 'profile') page = <Profile token={auth.token} user={auth.user} setUser={user => save({ ...auth, user })} go={setView} onLogout={logout} />
  else page = <Home token={auth.token} user={auth.user} go={setView} />

  return <><div className="bg"><i /><i /><i /></div><div className="fade" key={auth ? view.name : 'auth'}><Boundary>{page}</Boundary></div><Cursor /></>
}

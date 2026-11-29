import os, re, html, time, json, random, sqlite3, hashlib, secrets, uuid
import urllib.request, urllib.parse
from pathlib import Path
import jwt
from fastapi import FastAPI, WebSocket, WebSocketDisconnect, HTTPException, Header, UploadFile, File
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

SECRET = os.getenv("SECRET", "change-me-in-production")
DATA_DIR = Path(os.getenv("DATA_DIR", "."))   # на хостинге сюда можно подключить постоянный диск
DATA_DIR.mkdir(parents=True, exist_ok=True)
UPLOADS = DATA_DIR / "uploads"; UPLOADS.mkdir(exist_ok=True)

# ---------- База данных: Postgres на хостинге (если задан DATABASE_URL), SQLite у тебя дома ----------
import threading
DATABASE_URL = os.getenv("DATABASE_URL", "").strip()
PG = bool(DATABASE_URL)
LOCK = threading.Lock()
if PG:
    import psycopg
    INTEGRITY = (sqlite3.IntegrityError, psycopg.errors.UniqueViolation)
    _pg = {"conn": None}
else:
    INTEGRITY = (sqlite3.IntegrityError,)
    _lite = sqlite3.connect(str(DATA_DIR / "watch.db"), check_same_thread=False, isolation_level=None)

def sql(query, params=(), fetch=None):
    """Один запрос к базе. fetch: None | "one" | "all"."""
    with LOCK:
        if not PG:
            cur = _lite.execute(query, params)
            return cur.fetchone() if fetch == "one" else cur.fetchall() if fetch == "all" else None
        q = query.replace("?", "%s")
        for attempt in (1, 2):   # если соединение оборвалось (база «засыпала») — переподключаемся
            try:
                if _pg["conn"] is None or _pg["conn"].closed:
                    _pg["conn"] = psycopg.connect(DATABASE_URL, autocommit=True)
                cur = _pg["conn"].execute(q, params)
                return cur.fetchone() if fetch == "one" else cur.fetchall() if fetch == "all" else None
            except psycopg.OperationalError:
                _pg["conn"] = None
                if attempt == 2:
                    raise

_ID = "serial primary key" if PG else "integer primary key"
_TS = "double precision" if PG else "real"
sql(f"create table if not exists users(id {_ID}, username text unique, display text, pw text, salt text, avatar text default '')")
sql(f"create table if not exists history(id {_ID}, user_id integer, title text, video text, ts {_TS})")
sql("create index if not exists hist_user on history(user_id, ts)")
sql(f"create table if not exists friends(id {_ID}, a integer, b integer, status text, ts {_TS})")
sql("create unique index if not exists friends_pair on friends(a, b)")
try:  # для старых локальных баз без колонки фото
    sql("alter table users add column avatar text default ''")
except Exception:
    pass

app = FastAPI()
app.mount("/media", StaticFiles(directory=UPLOADS), name="media")


class Cred(BaseModel):
    username: str
    password: str
    display: str = ""

class RoomIn(BaseModel):
    video: str = ""
    title: str = ""

class ProfileIn(BaseModel):
    display: str | None = None
    username: str | None = None
    avatar: str | None = None


# ---------- helpers ----------
def hash_pw(pw, salt):
    return hashlib.pbkdf2_hmac("sha256", pw.encode(), salt.encode(), 100_000).hex()

def norm_username(s, strict=True):
    s = s.strip().lstrip("@")
    if strict and not re.fullmatch(r"[A-Za-z0-9_]{3,20}", s):
        raise HTTPException(400, "Юзернейм: 3–20 символов, только латиница, цифры и _")
    return "@" + s.lower()

def row_to_user(row):
    return {"id": row[0], "username": row[1], "display": row[2], "avatar": row[3] or ""}

def get_user(uid):
    row = sql("select id,username,display,avatar from users where id=?", (uid,), "one")
    return row_to_user(row) if row else None

def make_token(uid):
    return jwt.encode({"sub": str(uid), "exp": time.time() + 7 * 86400}, SECRET, "HS256")

def user_from_token(token):
    try:
        u = get_user(int(jwt.decode(token, SECRET, ["HS256"])["sub"]))
    except Exception:
        u = None
    if not u:
        raise HTTPException(401, "Нужно войти в аккаунт")
    return u

def current_user(authorization: str):
    return user_from_token(authorization.replace("Bearer ", ""))

def add_history(uid, title, video):
    if not video:
        return
    sql("delete from history where user_id=? and video=?", (uid, video))
    sql("insert into history(user_id,title,video,ts) values(?,?,?,?)",
        (uid, title or video.split("/")[-1][:80], video, time.time()))


# ---------- Регистрация / вход / профиль ----------
@app.post("/api/register")
def register(c: Cred):
    username = norm_username(c.username)
    if len(c.password) < 6:
        raise HTTPException(400, "Пароль от 6 символов")
    salt = secrets.token_hex(8)
    display = c.display.strip()[:30] or username.lstrip("@")
    try:
        uid = sql("insert into users(username,display,pw,salt) values(?,?,?,?) returning id",
                  (username, display, hash_pw(c.password, salt), salt), "one")[0]
    except INTEGRITY:
        raise HTTPException(400, "Такой юзернейм уже занят")
    return {"token": make_token(uid), "user": get_user(uid)}

@app.post("/api/login")
def login(c: Cred):
    row = sql("select id,pw,salt from users where username=?", (norm_username(c.username, False),), "one")
    if not row or hash_pw(c.password, row[2]) != row[1]:
        raise HTTPException(400, "Неверный юзернейм или пароль")
    return {"token": make_token(row[0]), "user": get_user(row[0])}

@app.get("/api/me")
def me(authorization: str = Header("")):
    return current_user(authorization)

@app.patch("/api/me")
def update_me(p: ProfileIn, authorization: str = Header("")):
    u = current_user(authorization)
    if p.display is not None:
        d = p.display.strip()[:30]
        if not d:
            raise HTTPException(400, "Имя не может быть пустым")
        sql("update users set display=? where id=?", (d, u["id"]))
    if p.avatar is not None:
        if p.avatar and (not p.avatar.startswith("data:image/") or len(p.avatar) > 150_000):
            raise HTTPException(400, "Фото слишком большое или это не картинка")
        sql("update users set avatar=? where id=?", (p.avatar, u["id"]))
    if p.username is not None:
        new = norm_username(p.username)
        try:
            sql("update users set username=? where id=?", (new, u["id"]))
        except INTEGRITY:
            raise HTTPException(400, "Такой юзернейм уже занят")
    return get_user(u["id"])

@app.get("/api/history")
def history(authorization: str = Header("")):
    u = current_user(authorization)
    rows = sql("select title,video,ts from history where user_id=? order by ts desc limit 50", (u["id"],), "all")
    return [{"title": r[0], "video": r[1], "ts": r[2]} for r in rows]


# ---------- Друзья ----------
class FriendIn(BaseModel):
    username: str

def room_of(uid):
    for pin, r in rooms.items():
        if any(x["id"] == uid for x in r["users"].values()):
            return pin
    return ""

def users_of(rows):
    return [{"id": r[0], "username": r[1], "display": r[2], "avatar": r[3] or ""} for r in rows]

@app.get("/api/friends")
def friends_list(authorization: str = Header("")):
    me = current_user(authorization)["id"]
    cols = "u.id,u.username,u.display,u.avatar"
    friends = users_of(sql(
        f"select {cols} from friends f join users u on u.id = case when f.a=? then f.b else f.a end "
        "where (f.a=? or f.b=?) and f.status='accepted' order by u.display", (me, me, me), "all"))
    for f in friends:
        f["pin"] = room_of(f["id"])
    incoming = users_of(sql(f"select {cols} from friends f join users u on u.id=f.a where f.b=? and f.status='pending'", (me,), "all"))
    outgoing = users_of(sql(f"select {cols} from friends f join users u on u.id=f.b where f.a=? and f.status='pending'", (me,), "all"))
    return {"friends": friends, "incoming": incoming, "outgoing": outgoing}

@app.post("/api/friends")
def friend_request(d: FriendIn, authorization: str = Header("")):
    me = current_user(authorization)["id"]
    target = sql("select id from users where username=?", (norm_username(d.username, False),), "one")
    if not target:
        raise HTTPException(404, "Пользователь с таким юзернеймом не найден")
    tid = target[0]
    if tid == me:
        raise HTTPException(400, "Это ваш собственный аккаунт")
    row = sql("select a,b,status from friends where (a=? and b=?) or (a=? and b=?)", (me, tid, tid, me), "one")
    if row:
        if row[2] == "accepted":
            raise HTTPException(400, "Вы уже друзья")
        if row[0] == me:
            raise HTTPException(400, "Заявка уже отправлена, ждём ответа")
        sql("update friends set status='accepted' where a=? and b=?", (tid, me))  # встречная заявка — сразу дружим
        return {"status": "accepted"}
    sql("insert into friends(a,b,status,ts) values(?,?,?,?)", (me, tid, "pending", time.time()))
    return {"status": "pending"}

@app.post("/api/friends/{uid}/accept")
def friend_accept(uid: int, authorization: str = Header("")):
    me = current_user(authorization)["id"]
    sql("update friends set status='accepted' where a=? and b=? and status='pending'", (uid, me))
    return {"ok": True}

@app.post("/api/friends/{uid}/decline")
def friend_decline(uid: int, authorization: str = Header("")):
    me = current_user(authorization)["id"]
    sql("delete from friends where a=? and b=? and status='pending'", (uid, me))
    return {"ok": True}

@app.delete("/api/friends/{uid}")
def friend_remove(uid: int, authorization: str = Header("")):
    me = current_user(authorization)["id"]
    sql("delete from friends where (a=? and b=?) or (a=? and b=?)", (me, uid, uid, me))
    return {"ok": True}


# ---------- YouTube: рекомендации и поиск ----------
def fetch_json(url):
    req = urllib.request.Request(url, headers={"User-Agent": "watchparty/1.0"})
    with urllib.request.urlopen(req, timeout=15) as r:
        return json.load(r)

def youtube_key():
    key = os.getenv("YOUTUBE_API_KEY", "").strip()
    f = Path("youtube_key.txt")
    if not key and f.exists():
        key = f.read_text().strip()
    if not key:
        raise HTTPException(400, "Не задан ключ YouTube. Положите его в файл backend/youtube_key.txt и перезапустите бекенд.")
    return key

def yt_get(path, params):
    params["key"] = youtube_key()
    return fetch_json(f"https://www.googleapis.com/youtube/v3/{path}?" + urllib.parse.urlencode(params))

def card(vid, sn):
    th = sn.get("thumbnails", {})
    return {"id": vid, "title": html.unescape(sn.get("title", "")),
            "channel": html.unescape(sn.get("channelTitle", "")),
            "thumb": (th.get("medium") or th.get("default") or {}).get("url", "")}

@app.get("/api/trending")
def trending(cat: str = "", authorization: str = Header("")):
    current_user(authorization)
    youtube_key()
    for region in dict.fromkeys([os.getenv("YT_REGION", "RU"), "US"]):
        params = {"part": "snippet,status", "chart": "mostPopular", "maxResults": 30, "regionCode": region}
        if cat.isdigit():
            params["videoCategoryId"] = cat
        try:
            items = yt_get("videos", params)["items"]
        except Exception:
            continue
        items = [i for i in items if i.get("status", {}).get("embeddable", True)]
        if items:
            return [card(i["id"], i["snippet"]) for i in items]
    raise HTTPException(502, "Не удалось загрузить рекомендации. Проверьте ключ и интернет.")

@app.get("/api/search")
def search(q: str, authorization: str = Header("")):
    current_user(authorization)
    youtube_key()
    try:
        items = yt_get("search", {"part": "snippet", "type": "video", "maxResults": 24, "q": q,
                                  "videoEmbeddable": "true"})["items"]
    except urllib.error.HTTPError:
        raise HTTPException(502, "YouTube отклонил запрос (неверный ключ или закончился дневной лимит поиска).")
    except Exception:
        raise HTTPException(502, "Поиск сейчас недоступен. Проверьте интернет.")
    return [card(i["id"]["videoId"], i["snippet"]) for i in items]


# ---------- Загрузка файла ----------
@app.post("/api/upload")
async def upload(file: UploadFile = File(...), authorization: str = Header("")):
    current_user(authorization)
    name = f"{uuid.uuid4().hex}{Path(file.filename).suffix.lower()}"
    with open(UPLOADS / name, "wb") as f:
        while chunk := await file.read(1024 * 1024):
            f.write(chunk)
    return {"url": f"/media/{name}"}


# ---------- Комнаты ----------
rooms = {}  # pin -> {video,title,playing,time,ts,owner,admins,users:{ws:user}}

def state(r):
    t = r["time"] + (time.time() - r["ts"] if r["playing"] else 0)
    return {"type": "state", "video": r["video"], "title": r["title"], "playing": r["playing"], "time": t}

def users_msg(r):
    return {"type": "users", "users": [
        {"id": u["id"], "name": u["display"], "username": u["username"], "avatar": u.get("avatar", ""), "admin": u["id"] in r["admins"]}
        for u in r["users"].values()]}

async def broadcast(r, msg, skip=None):
    for s in list(r["users"]):
        if s is not skip:
            try:
                await s.send_json(msg)
            except Exception:
                pass

@app.post("/api/rooms")
def create_room(data: RoomIn, authorization: str = Header("")):
    u = current_user(authorization)
    pin = str(random.randint(100000, 999999))
    while pin in rooms:
        pin = str(random.randint(100000, 999999))
    rooms[pin] = {"video": data.video, "title": data.title, "playing": False, "time": 0.0, "ts": time.time(),
                  "owner": u["id"], "admins": {u["id"]}, "users": {}}
    return {"pin": pin}

@app.get("/api/rooms/{pin}")
def room_exists(pin: str, authorization: str = Header("")):
    current_user(authorization)
    if pin not in rooms:
        raise HTTPException(404, "Комната с таким PIN не найдена")
    return {"pin": pin}

@app.websocket("/ws/{pin}")
async def room_ws(sock: WebSocket, pin: str, token: str = ""):
    try:
        u = user_from_token(token)
    except HTTPException:
        return await sock.close(4401)
    r = rooms.get(pin)
    if not r:
        return await sock.close(4404)
    await sock.accept()
    r["users"][sock] = u
    add_history(u["id"], r["title"], r["video"])
    await sock.send_json(state(r))
    await broadcast(r, users_msg(r))
    await broadcast(r, {"type": "join", "name": u["display"]}, skip=sock)
    is_admin = lambda: u["id"] in r["admins"]
    try:
        while True:
            m = await sock.receive_json()
            kind = m.get("type")
            if kind == "control":
                if is_admin():
                    r.update(playing=bool(m["playing"]), time=float(m["time"]), ts=time.time())
                    await broadcast(r, state(r), skip=sock)
                else:
                    await sock.send_json(state(r))  # зритель не управляет — возвращаем в синхрон
            elif kind == "set_video" and is_admin():
                r.update(video=str(m["video"])[:2000], title=str(m.get("title", ""))[:200],
                         playing=False, time=0.0, ts=time.time())
                for usr in r["users"].values():
                    add_history(usr["id"], r["title"], r["video"])
                await broadcast(r, state(r))
            elif kind == "role" and is_admin():
                tid = int(m["id"])
                if tid != r["owner"]:
                    (r["admins"].add if m.get("admin") else r["admins"].discard)(tid)
                    await broadcast(r, users_msg(r))
            elif kind == "chat":
                await broadcast(r, {"type": "chat", "user": u["display"], "uid": u["id"], "text": str(m["text"])[:1000]})
            elif kind == "voice" and len(m.get("audio", "")) < 3_000_000:
                await broadcast(r, {"type": "voice", "user": u["display"], "uid": u["id"], "audio": m["audio"]})
    except WebSocketDisconnect:
        pass
    finally:
        r["users"].pop(sock, None)
        if r["users"]:
            if not any(x["id"] in r["admins"] for x in r["users"].values()):
                r["admins"].add(next(iter(r["users"].values()))["id"])  # передаём админку, если админов не осталось
            await broadcast(r, users_msg(r))
            await broadcast(r, {"type": "leave", "name": u["display"]})
        else:
            rooms.pop(pin, None)


# ---------- Отдаём собранный сайт (для хостинга: один сервис вместо двух) ----------
DIST = Path(__file__).resolve().parent.parent / "frontend" / "dist"
if (DIST / "assets").exists():
    app.mount("/assets", StaticFiles(directory=DIST / "assets"), name="assets")

    @app.get("/{path:path}")
    def spa(path: str):
        f = (DIST / path).resolve()
        if path and f.is_file() and DIST.resolve() in f.parents:
            return FileResponse(f)
        return FileResponse(DIST / "index.html")

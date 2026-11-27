# Вместе — совместный просмотр

## Запуск
Терминал 1 (бекенд):
    cd backend
    python -m venv venv && source venv/bin/activate   # Windows: venv\Scripts\activate
    pip install -r requirements.txt
    uvicorn main:app --reload --port 8000

Терминал 2 (фронтенд):
    cd frontend
    npm install
    npm run dev
Открыть http://localhost:5173

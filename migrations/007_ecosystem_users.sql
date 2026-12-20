-- =====================================================================
-- 007 · Єдина база користувачів екосистеми SA-MASTER (Етап 1)
--
-- ЩО РОБИТЬ
--   1. Створює НОВУ таблицю users — один рядок на людину, ключ telegram_id.
--      Вона звʼязує: акаунт et.app (et_uid), майстра з бота (master_id), пошту.
--   2. Переносить у users усіх уже наявних майстрів із masters
--      з тарифом 'expert' і is_verified_master = 1 (ніхто не втратить доступ).
--
-- ЧОГО НЕ РОБИТЬ
--   • Не змінює і не видаляє жодної наявної таблиці чи колонки (masters,
--     requests, objects … лишаються як є). Жодного DROP / DELETE / RENAME.
--
-- БЕЗПЕЧНИЙ ПОВТОР
--   CREATE … IF NOT EXISTS та INSERT OR IGNORE — повторний запуск нічого не ламає.
--
-- ПЕРЕД ЗАПУСКОМ (обовʼязково):
--   SELECT sql FROM sqlite_master WHERE name = 'users';
--   Якщо запит щось повернув — таблиця users УЖЕ є. НЕ запускайте цей файл,
--   надішліть результат: зробимо міграцію через ALTER TABLE … ADD COLUMN.
--
-- ВІДКАТ
--   Нові колонки/таблиця нічого не ламають, якщо код їх не читає:
--   достатньо повернути попередню версію Worker (див. ROLLBACK у README).
--   Повне повернення даних: імпорт дампу з Кроку 0.
-- =====================================================================

CREATE TABLE IF NOT EXISTS users (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  telegram_id        TEXT UNIQUE,               -- головний ключ звʼязку (бот, et.app, Паспорт)
  et_uid             TEXT UNIQUE,               -- id акаунта et.app (u…) у сховищі sa-master-api
  email              TEXT,
  master_id          INTEGER,                   -- masters.id, якщо людина — майстер у боті
  username           TEXT,
  first_name         TEXT,
  plan               TEXT NOT NULL DEFAULT 'master'
                     CHECK (plan IN ('master', 'pro', 'expert')),
  plan_expires_at    TEXT,                      -- NULL = безстроково
  is_verified_master INTEGER NOT NULL DEFAULT 0, -- 1 = перевірений майстер (може брати обʼєкти)
  specialization     TEXT,                      -- сантехнік / плиточник / електрик …
  requested_plan     TEXT
                     CHECK (requested_plan IS NULL OR requested_plan IN ('pro', 'expert')),
  source             TEXT,                      -- звідки зʼявився: migration | et.app | bot
  created_at         TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at         TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_users_master_id ON users(master_id);
CREATE INDEX IF NOT EXISTS idx_users_email     ON users(email);

-- Захист наявних: кожен майстер, що вже є в боті, отримує повний доступ.
-- Тариф 'master' (Free) дістанеться лише новим реєстраціям (DEFAULT у таблиці).
INSERT OR IGNORE INTO users (
  telegram_id, master_id, username, first_name,
  plan, is_verified_master, specialization, source
)
SELECT
  CAST(m.telegram_id AS TEXT), m.id, m.username, m.first_name,
  'expert',
  -- заблокований адміном майстер тариф зберігає, але «перевіреним» не стає (не отримає заявок)
  CASE WHEN m.status = 'blocked' THEN 0 ELSE 1 END,
  m.specializations, 'migration'
FROM masters m
WHERE m.telegram_id IS NOT NULL;

-- Перевірка після запуску (має збігатися з кількістю майстрів):
--   SELECT plan, is_verified_master, COUNT(*) FROM users GROUP BY 1, 2;

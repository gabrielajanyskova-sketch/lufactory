-- Otisk hesla do adminu (SHA-256 z ADMIN_PASSWORD), se kterým bylo přihlášení
-- vydané. Po změně hesla otisk nesedí a všechna starší přihlášení přestanou
-- platit. Přihlášení vydaná před touto migrací otisk nemají → po nasazení je
-- potřeba se jednou přihlásit znovu.
ALTER TABLE admin_sessions ADD COLUMN password_fp TEXT;

# TradeStation / ts_connect — настройки проекта

Репозиторий: sulimenko/ts_connect.
Основная ветка: develop.
Среда исполнения: Node.js по .nvmrc (24).
Рабочая установка: ~/.ai-pipeline.
Версию, модель и параметры брать из действующей установки.
Процесс — AGENTS.md и ~/.ai-pipeline/GPTCHAT_PROTOCOL.md;
тестирование — ~/.ai-pipeline/TESTING_POLICY.md.
Контракт и Review — по примерам ~/.ai-pipeline/examples/.
Исторические инструкции не определяют действующую очередь.

## Проверки и источники проекта

BASE_BRANCH=develop CHECK_MODE=default bash doc/ai/project-checks.sh:
default — npm run lint + npm run types; test/full — npm test (уже включает lint и types).
Обычная задача CODE ONLY, без полного suite по умолчанию. Сначала проверять состав scripts и
отсутствие production side effects. Дополнительные проверки по scope.
Источники: AGENTS.md, doc/ai/project-invariants.md, doc/blueprint.md,
doc/openapi_20260411.md, официальный совместимый контракт TradeStation/Impress
и фактический код. Docker и production mutations не запускать автоматически.

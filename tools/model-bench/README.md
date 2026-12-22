# @stajz/model-bench

Bağımlılıksız Node.js yerel model ölçüm aracı (`M01-W04-G12-P01`).  
Ölçüm protokolü: `project_context/requirements/model_olcum_protokolu.md`.

## Sınırlar
- Yalnız yerel loopback adreslerine (`127.0.0.1`, `localhost`, `[::1]`) bağlanır.
- `*-cloud` / `:cloud` (ör. `gemma4:31b-cloud`) model etiketlerini reddeder.
- Yalnız sentetik veri kullanır; `vision` PNG'leri `src/synth-png.mjs` ile deterministik üretilir.
  Sentetik görseller OCR/kutu var-yok/düz dikdörtgen yapıştırma ve bulanıkta `uncertain` dönme
  davranışını ölçer; gerçek ıslak imza/kaşe dokusunu veya sahteciliği doğrulamaz.
- Büyük çıktılar ve PNG'ler `results/` altında tutulur ve Git'e eklenmez.

## Test
```bash
node --test tools/model-bench/test/*.test.mjs
```

## Kullanım
```bash
node tools/model-bench/bin/bench.mjs \
  --endpoint http://127.0.0.1:11434 \
  --protocol ollama \
  --model qwen3.5:4b \
  --tasks extraction,vision,cited_qa,tool_call,injection \
  --repeats 3 \
  --warmup 1 \
  --seed 42 \
  --temperature 0 \
  --num-ctx 8192 \
  --think false \
  --machine-state idle \
  --output tools/model-bench/results/qwen3.5-4b.json \
  --markdown tools/model-bench/results/qwen3.5-4b.md
```

OpenAI-uyumlu yerel sunucu için `--protocol openai` verilir (`POST /v1/chat/completions`).
Başka süreçler/ajanlar çalışırken alınan koşular `--machine-state busy` ile `FLAGGED` işaretlenir.

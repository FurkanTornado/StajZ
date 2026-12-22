# StajZ sözleşme ve kural paketleri

Node.js kurulu olmalıdır. pnpm'i global kurmadan, sabit sürümle kurun ve test edin:

```sh
npx pnpm@10.25.0 install --frozen-lockfile
npx pnpm@10.25.0 check
```

`check`, TypeScript tip kontrolünü ve Vitest testlerini çalıştırır. Testler ağ bağlantısı veya gerçek OCR/model hizmeti kullanmaz.

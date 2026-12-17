# King Taxi (الملك تكسي)

لعبة تاكسي 3D للمتصفح مبنية بـ React + Vite + Three.js، مع أصول أصلية مولّدة/مبنية عبر Blender (GLB) وصوت Web Audio.

## التشغيل

```bash
npm install
npm run dev
```

ثم افتح: `http://127.0.0.1:5173/`

مسارات مهمة:
- `/` الصفحة الرئيسية
- `/play/taxi` اللعبة
- `/play/taxi?touch=1` إجبار واجهة اللمس

## الأوامر

```bash
npm test        # node --test tests/taxi.test.js
npm run lint    # eslint src tests --max-warnings=0
npm run build   # vite build
npm run preview
```

## Blender (أصول اللعبة)

يتطلب Blender مثبتاً (المشروع تم بناؤه مع Blender 5.2).

```bash
blender -b --factory-startup --python tools/blender/taxi.py
blender -b --factory-startup --python tools/blender/check_taxi.py
blender -b --factory-startup --python tools/blender/render_taxi.py
```

- النماذج: `public/models/taxi/*.glb`
- معاينات: `report-img/taxi/`
- غلاف اللعبة: `public/games/taxi.webp`

## المفاتيح (PC)

- WASD / الأسهم: قيادة
- Space: فرامل يد
- Shift: Nitro
- C: كاميرا
- H: بوق
- M: الخريطة
- P: إيقاف
- R: إيقاف مؤقت ثم R مرة ثانية لإعادة الوردية
- Esc: رجوع/إيقاف

## ملاحظات

- واجهة اللمس تدعم أزرار/Joystick/Tilt (يتطلب إذن DeviceOrientation على iOS).
- الحفظ المحلي: `king:taxi:save` ولوحة النتائج: `king:leaderboard`.
- كل النصوص من قاموس `ar/en/de` في `src/i18n/dict.js`.

## License

MIT — see [LICENSE](./LICENSE).

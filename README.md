# King Taxi (الملك تكسي)

لعبة تاكسي 3D للمتصفح مبنية بـ React + Vite + Three.js، مع أصول أصلية مولّدة/مبنية عبر Blender (GLB) وصوت Web Audio.

**محاكي يوم عمل بلا مؤقت:** تختار المدينة وتشتغل كما تريد، وتنهي اليوم متى شئت (Feierabend).
- عدّاد أجرة (Taxameter) باليورو: 4.30€ أساسية + 2.50€/كم + 0.60€/دقيقة انتظار.
- بقشيش حسب تقييم الراكب (نجوم).
- وقود ومحطات تعبئة، وونش بـ35€ عند نفاد الوقود.
- حدود السرعة لكل شارع، ورادارات بغرامات ألمانية، وإشارات مرور.
- محفظة ومهنة محفوظة بين الأيام.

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
npm test        # node --test tests/*.test.js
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

## خرائط المدن الحقيقية (OpenStreetMap)

الشوارع والمباني تُسحب مرة واحدة من OpenStreetMap وتُحفظ كملف مضغوط في `public/cities/<id>.json`، وتُحمَّل فقط عند اختيار المدينة.
- مستطيلات المدن في `tools/osm/cities.json`. الجاهزة الآن: فايمار (المدينة القديمة) وبرلين ميتّه (من البوابة إلى ألكسندربلاتز). القادمة: هامبورغ، ميونخ، كولونيا، فرانكفورت.
- المدينة تُفتح في اللعبة عندما تصبح `status: 'ready'` في `src/game/cityCatalog.js`.

```bash
node tools/osm/fetch-city.mjs weimar          # يحفظ tools/osm/raw/weimar.json من Overpass (OVERPASS_URL لتغيير الخادم)
node tools/osm/fetch-city.mjs weimar --print  # يطبع الاستعلام فقط (للتصدير اليدوي من overpass-turbo.eu)
node tools/osm/bake-city.mjs weimar           # يحوّله إلى public/cities/weimar.json
```

بيانات الخرائط © OpenStreetMap contributors، بترخيص [ODbL](https://opendatacommons.org/licenses/odbl/). الإشارة تظهر في القائمة وفي شاشة اختيار المدينة.

## الأوتوبان (القيادة بين المدن)

- لكل مدينة حقيقية بوابة على حافة الخريطة (لافتة زرقاء «Autobahn»). اخرج منها وأنت تقود فتنتقل إلى الأوتوبان، وفي آخره تصل إلى المدينة الأخرى.
- الرابط الحالي فايمار ↔ برلين عبر A9، المسافة الحقيقية 280 كم والرحلة في اللعبة 5–8 دقائق. اللافتات تعرض الكيلومترات الحقيقية المتبقية.
- السرعة القصوى للسيارة على الأوتوبان نحو 165 كم/س. فيه مقاطع بحد 120 مع كاميرات سرعة، ومقاطع بلا حد. يوجد أيضاً «Rastplatz Fläming» بمحطة وقود في كل اتجاه.
- **ركاب بين المدن** (نحو 12% من الطلبات، بإطار أزرق): السعر ثابت (Festpreis) ويبلغ نحو 120 € من فايمار إلى برلين، والوجهة معلم في المدينة الأخرى.
- الروابط معرّفة في `src/game/autobahn.js` (`AUTOBAHN_LINKS`)، وموضع البوابة يُستخرج عند التحويل من `autobahn` في `tools/osm/cities.json`.

## المفاتيح (PC)

- WASD / الأسهم: قيادة
- Space: فرامل يد
- Shift: Nitro
- C: كاميرا
- H: بوق
- M: الخريطة
- P: إيقاف
- R: إيقاف مؤقت ثم R مرة ثانية لإنهاء يوم العمل
- T: طلب ونش (عند نفاد الوقود)
- Esc: رجوع/إيقاف

## ملاحظات

- واجهة اللمس تدعم أزرار/Joystick/Tilt (يتطلب إذن DeviceOrientation على iOS).
- الحفظ المحلي: `king:taxi:save` (المحفظة، الوقود، المدينة، إحصاءات المهنة، الترقيات).
- كل النصوص من قاموس `ar/en/de` في `src/i18n/dict.js`.

## License

MIT — see [LICENSE](./LICENSE).

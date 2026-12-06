# Як опублікувати BRNV Audio Looper у Microsoft Store

Модель продажу: платне завантаження, одноразова покупка, без безкоштовної версії й без пробного періоду.

## 1. Акаунт розробника (один раз)

1. Відкрий https://storedeveloper.microsoft.com і натисни **Get started**.
2. Увійди своїм особистим акаунтом Microsoft (Outlook/Hotmail/Xbox).
3. Тип акаунта: **Individual developer**. Для фізичної особи це безкоштовно.
4. Пройди перевірку особи: фото паспорта або ID-картки і селфі.
5. **Publisher display name**: `BRNV Apps`. Ця назва видна в Store під програмою.

## 2. Резерв назви

1. Відкрий https://partner.microsoft.com/dashboard → **Apps and games**.
2. Натисни **+ New product** → **MSIX or PWA app**.
3. Введи `BRNV Audio Looper` → **Check availability** → **Reserve product name**.

## 3. Дані для збірки: надішли їх мені

1. У програмі відкрий **Product management → Product identity**.
2. Скопіюй три рядки:
   - `Package/Identity/Name`
   - `Package/Identity/Publisher` (починається з `CN=`)
   - `Package/Properties/PublisherDisplayName`
3. Я впишу їх у `msix/store-identity.json` і зберу фінальний `.msix` командою:
   ```
   powershell -File msix\build-msix.ps1
   ```
   Готовий файл з'явиться в `src-tauri\target\release\bundle\msix\`.

## 4. Виплати й податки (без цього гроші не прийдуть)

1. Відкрий **Settings (шестерня) → Account settings → Payout and tax**.
2. Додай банківський рахунок для виплат.
3. Заповни податкову анкету **W-8BEN**: країна Ukraine, ІПН, treaty benefits → Article 12(2), ставка 10 % (без договору було б 30 %).
4. Перевір, що твоя країна є серед підтримуваних для виплат.

## 5. Сабмішн: Start your submission

### Pricing and availability
- **Markets**: всі ринки або вибрані.
- **Visibility**: Public.
- **Free trial**: No free trial.
- **Base price**: `5.99 USD`. У списку це «тир»; для інших валют ціни підставляться автоматично.

### Properties
- **Category**: Music, підкатегорія за бажанням.
- **Privacy policy URL**: краще вказати навіть для офлайн-програми. Достатньо простої сторінки з текстом «Програма не збирає й не передає персональні дані; всі файли обробляються локально».
- **Support contact**: e-mail або сайт для підтримки.

### Age ratings
Анкета IARC: на всі питання відповідай «ні», бо насильства, чату й покупок у програмі немає. Буде рейтинг 3+ / Everyone.

### Packages
Перетягни `BRNV-Audio-Looper_<версія>_x64.msix`, який я зберу. Device family: **Windows 10/11 Desktop**.

### Store listings
Заповни **English (United States)** і, за бажанням, **Ukrainian**:
- **Description**: опис (чернетку можу написати я).
- **Screenshots**: мінімум 1, рекомендовано 3–5, розмір 1366×768 або більший.
- **Store logos**: необов'язково, іконка береться з пакета.
- **Short description** і **Keywords**: необов'язково, але допомагають у пошуку.

### Submission options
Програма використовує обмежену можливість `runFullTrust`, бо це звичайна десктоп-програма. У полі **Restricted capabilities** напиши:
> The app is a desktop (Win32) application packaged as MSIX. runFullTrust is required to run the bundled FFmpeg tools that decode and encode the user's audio files locally.

## 6. Відправка
Натисни **Submit to the Store**. Сертифікація зазвичай займає до 3 робочих днів. Якщо щось не так, Microsoft пише конкретну причину, ми її виправляємо й відправляємо знову.

## Оновлення (баг-фікси)
1. Я виправляю, піднімаю версію й збираю новий `.msix`.
2. У Partner Center: **Update** → **Packages** → завантаж новий файл → **Submit**.
3. Хто вже купив, отримає оновлення автоматично й безкоштовно.

## Окремо: `.exe` для своїх людей
Інсталятор лежить у `src-tauri\target\release\bundle\nsis\`. Він не підписаний, тому Windows покаже синє вікно SmartScreen. Тоді треба натиснути **Більше інформації → Все одно запустити**. Нормальний сертифікат коштує грошей, і для друзів він не потрібен.

## Ліцензія FFmpeg
Програма містить FFmpeg 8.1 у LGPL-збірці від BtbN. Це окремі незмінені `.exe`, тож продаж програми дозволений. Умова одна: тексти ліцензій і посилання на вихідний код лежать у теці `licenses` (`THIRD_PARTY_NOTICES.txt`) і мають там лишатися. Вони вже потрапляють і в `.msix`, і в `.exe`.

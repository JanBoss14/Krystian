# Karta godzin

Strona, na której pracownicy szkół wpisują godziny planowe (P) i doraźne (D), osobno dla każdej szkoły. Wyznaczone osoby akceptują każdy dzień, a administrator pobiera raport do Excela, zarządza kontami i widzi historię logowań. Działa w Cloudflare (Pages z bazą D1 albo Workers z Durable Objects) albo na własnym serwerze z Node.js 22.13 lub nowszym.

- **Tygodnie** biegną od poniedziałku do niedzieli. Dni innego miesiąca, święta i przerwy z Ustawień są zablokowane, także po stronie serwera.
- **Norma** jest tygodniowa (pensum) i maleje o 1/5 za każdy zablokowany dzień od poniedziałku do piątku. Godziny ponad normę to nadwyżka P + D nad normą, liczona osobno w każdym tygodniu.
- **Zmiana godzin** cofa akceptację tego dnia. Korekty innych osób i zmiany zaakceptowanych godzin zostawiają ślad na karcie.
- **Listę pracowników** wczytuje się w Użytkownikach z pliku .xlsx lub .csv. Strona tworzy hasła tymczasowe i zapisuje je do pliku.

## Podgląd z przykładowymi danymi

```
npm run demo
```

Otwórz http://localhost:3000. Loginy: `admin` (administrator), `dyrektor` (akceptuje godziny) i `anna.kowalska` (pracownik), hasło `demo-karta-2026`. Każde uruchomienie tworzy dane od nowa w `data/demo.db`.

## Wdrożenie w Cloudflare

### Najprościej: jeden plik ZIP w panelu

Bez GitHuba, terminala i instalowania programów. `npm run paczka` tworzy zawartość pliku ZIP w `dist/strona` i wypisuje kod startowy (każda paczka ma własny).

1. W panelu Cloudflare utwórz bazę D1 o dowolnej nazwie.
2. Utwórz projekt **Pages** (nie Worker) i wgraj ZIP.
3. W ustawieniach projektu dodaj Binding typu D1 o nazwie `DB`.
4. Wgraj ten sam ZIP drugi raz, żeby podpięcie bazy zaczęło działać.

Zamiast kodu startowego można od razu ustalić hasło konta `admin`: `ADMIN_PASSWORD=... npm run paczka`. W pliku jest tylko jego skrót. Taka paczka ustawia też nowe hasło, jeśli konto już istnieje, więc przydaje się po utracie dostępu.

Osoby akceptujące można ustalić z góry w pliku `dane/akceptujacy.json` (poza repozytorium), na przykład `{"login1": ["LO"], "login2": "*"}`. Przy aktualizacji zamiast hasła podaj `ADMIN_HASH`, skrót z poprzedniej paczki, żeby nie cofnąć zmienionego hasła.

Aktualizacja to wgranie nowego ZIP-a. Dane są w bazie D1, więc zostają. Region danych wybiera się przy tworzeniu bazy.

### Inne sposoby

Bez instalowania czegokolwiek (potrzebne konto Cloudflare i GitHub, repozytorium musi być publiczne):

[![Wdróż w Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/JanBoss14/Krystian)

Z własnego komputera: dwukrotne kliknięcie `WDROZ-Windows.bat` lub `WDROZ-Mac.command`, opis w `INSTRUKCJA.txt`. Poniżej to samo ręcznie.

Potrzebujesz konta Cloudflare i [Node.js](https://nodejs.org) 22.13 lub nowszego. W folderze projektu uruchom po kolei:

```
npm install
npx wrangler login
npm run deploy
npx wrangler secret put SETUP_CODE
```

1. `wrangler login` otworzy przeglądarkę, żeby połączyć się z Twoim kontem.
2. `npm run deploy` wyśle stronę i pokaże jej adres, na przykład `https://karta-godzin.twoja-nazwa.workers.dev`.
3. Ostatnie polecenie zapyta o kod startowy. Wymyśl długi, na przykład 20 losowych znaków. Chroni on nową stronę, zanim założysz konto administratora.
4. Wejdź na adres strony, wpisz kod startowy, nazwę szkoły i własne hasło. Od tej chwili logujesz się jako `admin`, a kod startowy przestaje działać.

Własną domenę dodasz w panelu Cloudflare: Workers, `karta-godzin`, ustawienia domen. Kolejne wersje wysyłasz przez `npm run deploy`, dane zostają.

**Koszt:** aplikacja jest przygotowana na darmowy plan Workers i nie wymaga karty płatniczej ani własnej domeny. Darmowy plan pozwala na 100 000 żądań i 100 000 zapisanych wierszy dziennie oraz 10 ms czasu procesora na żądanie. Sumy raportu i plik Excel liczy przeglądarka, a nie serwer.

**Dane w UE:** `DATA_REGION` w `wrangler.jsonc` ma wartość `eu`. Nie zmieniaj jej po starcie, bo aplikacja zacznie wtedy od pustej bazy. Nie zmieniaj też nazw `KartaGodzin` i `karta-godzin` ani nie usuwaj Workera, bo stracisz dostęp do danych.

**Kopia zapasowa:** co miesiąc pobierz raport Excel z zakładki Raport. Osobnego przycisku pełnej kopii bazy nie ma.

Próba na własnym komputerze: utwórz plik `.dev.vars` z linią `SETUP_CODE=...` i uruchom `npm run dev:cloudflare`.

## Uruchomienie na własnym serwerze

```
npm start
```

Przy pierwszym starcie w konsoli pojawi się kod startowy. Wpisz go na stronie i załóż konto administratora.

Z Dockerem:

```
docker build -t karta-godzin .
docker run -p 3000:3000 -v karta-dane:/app/data karta-godzin
```

**Strona musi działać przez HTTPS**, także w sieci firmowej (wyjątek: `localhost`). Bez tego przeglądarka nie pozwoli się zalogować. Postaw przed nią serwer pośredniczący (Caddy, nginx) i ustaw `TRUST_PROXY=1` oraz `COOKIE_SECURE=1`. `TRUST_PROXY` włączaj tylko wtedy, gdy aplikacja jest dostępna wyłącznie przez ten serwer, inaczej można podrobić adres IP w historii logowań.

| Zmienna | Znaczenie | Domyślnie |
|---|---|---|
| `PORT` | port | `3000` |
| `DB_FILE` | plik bazy danych | `data/karta.db` |
| `SETUP_CODE` | kod do założenia konta administratora | losowy |
| `TRUST_PROXY` | `1`: adres IP z nagłówka serwera pośredniczącego | wyłączone |
| `COOKIE_SECURE` | `1`: sesja tylko przez HTTPS | wyłączone |
| `APP_TZ` | strefa czasowa | `Europe/Warsaw` |
| `LOGIN_LOG_DAYS` | ile dni trzymać historię logowań | `365` |

Kopia zapasowa: `sqlite3 data/karta.db ".backup kopia.db"`. Nie kopiuj samego pliku `.db` przy działającej aplikacji, bo część danych jest w pliku `-wal`.

## Zasady działania

- **Obieg karty:** pracownik wpisuje godziny, wysyła miesiąc, administrator zatwierdza albo zwraca z komentarzem. Zatwierdzonej karty nikt nie zmieni bez jej ponownego otwarcia. Własną kartę administratora zatwierdza inny administrator, jeśli taki jest.
- **Blokada konta** działa od razu, kończy wszystkie sesje i wymaga podania powodu. Kont nie da się usunąć, żeby zachować ewidencję.
- **Hasła:** nowe konto dostaje hasło tymczasowe, które trzeba zmienić. Po 5 błędnych próbach na dany login z jednego adresu IP (lub 30 łącznie z tego adresu) logowanie jest wstrzymane na 15 minut.
- **Ochrona haseł:** hasło nie opuszcza przeglądarki. Jest w niej przeliczane na klucz (PBKDF2, 600 000 powtórzeń), a serwer przechowuje tylko skrót tego klucza. Wymagania co do długości hasła sprawdza przeglądarka.
- **Dziennik zmian** zapisuje, kto i kiedy zmienił wpis, konto lub kartę.

## Obliczenia i podstawa prawna

Sprawdzone 26.12.2026 w tekstach jednolitych z api.sejm.gov.pl: Kodeks pracy (Dz.U. 2026 poz. 1245), ustawa o dniach wolnych od pracy (Dz.U. 2025 poz. 296).

- Norma miesiąca: dni od poniedziałku do piątku razy norma dzienna, minus norma za każde święto poza niedzielą (art. 130 § 1 i 2 k.p., przy miesięcznym okresie rozliczeniowym). Usprawiedliwiona nieobecność obniża normę (art. 130 § 3).
- 15-minutowa przerwa z art. 134 k.p. jest wliczana do czasu pracy, więc się jej nie odejmuje.
- System oznacza odstęp między dniami pracy krótszy niż 11 godzin (uproszczona kontrola art. 132 § 1 k.p.).

„Ponad normę dnia” to nie to samo co nadgodziny. Te zależą od systemu czasu pracy, rozkładu i okresu rozliczeniowego (art. 151 k.p.), więc rozlicza je osoba od kadr lub płac. Aplikacja nie obsługuje systemu równoważnego, pory nocnej ani limitów urlopu.

## Testy

```
npm test
node test/smoke.js http://localhost:8787 KOD_STARTOWY
```

Drugie polecenie sprawdza działającą aplikację i tworzy w niej konta testowe, więc nie używaj go na prawdziwej bazie.

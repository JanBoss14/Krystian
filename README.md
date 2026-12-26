# Karta godzin

Strona do raportowania godzin pracy z panelem administratora. Działa na Node.js 22.13 lub nowszym i nie wymaga instalowania żadnych pakietów.

## Podgląd z przykładowymi danymi

```
npm run demo
```

Otwórz http://localhost:3000. Loginy: `admin` (administrator) i `anna.kowalska` (pracownik), hasło `demo-karta-2026`. Każde uruchomienie tworzy dane od nowa w `data/demo.db`.

## Uruchomienie w firmie

```
npm start
```

Przy pierwszym starcie w konsoli pojawi się hasło do konta `admin`. Można je też ustawić samemu w zmiennej `ADMIN_PASSWORD`. Potem w panelu ustaw nazwę firmy, projekty i dodaj pracowników.

Z Dockerem:

```
docker build -t karta-godzin .
docker run -p 3000:3000 -v karta-dane:/app/data karta-godzin
```

**Strona dostępna z internetu musi działać przez HTTPS.** Postaw przed nią serwer pośredniczący (Caddy, nginx) i ustaw `TRUST_PROXY=1` oraz `COOKIE_SECURE=1`. `TRUST_PROXY` włączaj tylko wtedy, gdy aplikacja jest dostępna wyłącznie przez ten serwer, inaczej można podrobić adres IP w historii logowań.

| Zmienna | Znaczenie | Domyślnie |
|---|---|---|
| `PORT` | port | `3000` |
| `DB_FILE` | plik bazy danych | `data/karta.db` |
| `ADMIN_PASSWORD` | hasło pierwszego administratora | losowe |
| `TRUST_PROXY` | `1`: adres IP z nagłówka serwera pośredniczącego | wyłączone |
| `COOKIE_SECURE` | `1`: sesja tylko przez HTTPS | wyłączone |
| `APP_TZ` | strefa czasowa | `Europe/Warsaw` |
| `LOGIN_LOG_DAYS` | ile dni trzymać historię logowań | `365` |

Kopia zapasowa: `sqlite3 data/karta.db ".backup kopia.db"`. Nie kopiuj samego pliku `.db` przy działającej aplikacji, bo część danych jest w pliku `-wal`.

## Zasady działania

- **Obieg karty:** pracownik wpisuje godziny, wysyła miesiąc, administrator zatwierdza albo zwraca z komentarzem. Zatwierdzonej karty nikt nie zmieni bez jej ponownego otwarcia. Własną kartę administratora zatwierdza inny administrator, jeśli taki jest.
- **Blokada konta** działa od razu, kończy wszystkie sesje i wymaga podania powodu. Kont nie da się usunąć, żeby zachować ewidencję.
- **Hasła:** nowe konto dostaje hasło tymczasowe, które trzeba zmienić. Po 5 błędnych próbach na dany login z jednego adresu IP (lub 30 łącznie z tego adresu) logowanie jest wstrzymane na 15 minut.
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
```

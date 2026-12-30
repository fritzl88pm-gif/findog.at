# Administrationsoberfläche

Die Administration startet mit einer Übersicht ohne eigene Datenabfragen.
Die acht Bereiche sind unter Benutzer & Feedback, Inhalte und System gruppiert.
Ab 1000 px verfügbarer Administrationsbreite erscheint eine interne Seitenleiste;
bei weniger Platz steht darüber eine aufklappbare Bereichsauswahl. Die globale
Findog-Navigation bleibt erreichbar. Bereichswechsel fokussieren die Überschrift.

## Arbeitsabläufe

- **Benutzer:** E-Mail-Suche, Kontoauswahl, Profil und bestehender Anfrageverlauf.
  Neue Konten werden in einem Dialog angelegt. Das eigene Administratorkonto
  kann weiterhin nicht über die Benutzerverwaltung gelöscht werden.
- **Rückmeldungen:** ausschließlich negative Fred-Rückmeldungen, mit Suche und
  Benutzerfilter. Eine Auswahlliste öffnet den vollständigen Kontext daneben
  beziehungsweise darunter.
- **Downloads:** Kategorien und Dateiliste, Suche nach Titel oder Dateiname,
  Metadatenbearbeitung und separater Uploaddialog.
- **Plattformupdates:** nach Status gefilterte Meldungsliste und Editor mit
  Entwurf, Veröffentlichung und Archivierung. Auf der Startseite und in der
  Administration werden ausschließlich Plattformupdates angezeigt. Die API
  erlaubt nur das Anlegen, Bearbeiten und Soft-Löschen von `kind = product`.
  Bestehende Rechtsmeldungen und ihr Auditverlauf bleiben unverändert gespeichert;
  sie werden nicht mehr ausgeliefert. Dafür ist keine Migration erforderlich.
- **BFG Newsletter:** datierte Ausgaben mit Editor und vorhandener Soft-Löschung.
- **Dokumentverarbeitung:** getrennte Abschnitte für Fred-Anhänge, OCR und
  Belegauswertung. Der Beleg-Prompt ist standardmäßig eingeklappt.
- **Nutzung & Systemstatus:** vorhandene OmniRoute-Zeiträume, Metriken,
  Kostenschätzungen, Routen und Providerzustände in einem einheitlichen Layout.
- **Winteranimationen** zeigt die Alpenlandschaft als Vorschau. Der Schalter
  unter **Konto → Administration → System → Winteranimationen** speichert
  die Einstellung für alle angemeldeten Nutzer.

Benutzer und Dokumenteinstellungen laden erst beim Öffnen ihres Bereichs.
Lesevorgänge werden bei Bereichswechsel abgebrochen; verspätete Antworten
ändern den neuen Bereich nicht. Fehlgeschlagene Einstellungen können erneut
angefordert werden und sind bis zum erfolgreichen Laden nicht bearbeitbar.

Ein gemeinsamer Guard schützt ungespeicherte Formulare beim Wechsel von
Bereichen, Datensätzen und beim Schließen von Dialogen. Browser-Neuladen und
Tab-Schließen verwenden die native Warnung des Browsers. Laufende Schreibvorgänge
sperren weitere Schreibaktionen und Bereichswechsel. Speicherfehler erhalten
die Eingaben. Native Dialoge unterstützen Escape und geben den Fokus nach dem
Schließen zurück. Bestehende Löschbestätigungen bleiben bestehen.

Der Administrationsumbau vom 5. September enthält keine API-, Rechte- oder
Schemaänderung und keine Migration. Der
Anfrageverlauf stammt weiterhin aus vorhandenen Nachrichten; Audit und
Provenienz werden unverändert über die bestehenden Endpunkte geführt.

## Winteranimationen

Die Migration `20261230001514_winter_settings.sql` legt eine einzelne Zeile
in `public.winter_settings` an. Die Effekte sind anfangs ausgeschaltet.
Nur die Admin-API darf die Einstellung ändern. Sie speichert den Zeitpunkt
und die ID des letzten bearbeitenden Administrators. Ein erneuter Lauf der
Migration behält die Einstellung bei.

Die Anwendung liest den Schalter über `GET /api/settings` bei der Anmeldung,
beim Neuladen und beim Start einer neuen Unterhaltung. Bei einem Lesefehler
bleiben die Effekte aus. Der Adminbereich meldet Fehler beim Laden oder
Speichern und bietet einen erneuten Versuch an.

Die Winterlandschaft nutzt den freien Platz unter der Eingabe. Über die
Pausentaste lässt sich die Bewegung für diese Startansicht anhalten. Bei Freds
Antworten erscheint ein Schneekristall neben seinem Namen. Am Fuß der letzten
gespeicherten Webantwort winkt kurz ein Schneemann, und ein Rotkehlchen landet
auf seinem Zweig. Die Szene nutzt den freien Platz rechts neben der Bewertung.
Bei aktivierter Bewegungsreduktion bleiben die Wintermotive statisch. Die Dekoration verändert
weder Nachrichteninhalte noch Quellen, Freigaben oder PDF-Exporte.

## Lokale Prüfung, 5. September 2026

- TypeScript und Produktionsbuild erfolgreich; ESLint ohne Fehler
  (vier bestehende Warnungen außerhalb der Änderung).
- Sieben neue Interaktionstests in `src/components/admin-workspace.test.ts`:
  Bereichsauswahl und Fokus, Entwurfsschutz, Schreibsperren, Dialogschluss,
  Fehlererhalt, Feedbackauswahl und Quellenerhalt beim Speichern.
  Alle Requests laufen gegen isolierte Testantworten; keine Produktivschreibzugriffe.
- Gesamtlauf: 2131 Tests bestanden, sechs bestehende Fehler außerhalb des
  Adminumbaus: zwei CRLF-abhängige Fred-UI-Prüfungen, drei Prüfungen fehlender
  externer Fredrun-Bilder und eine veraltete Erwartung zur Position des
  Rentenrechners im bereits zuvor gruppierten Hauptmenü.
- Offen: visuelle Prüfung bei 390, 768, 1280 und 1920 px sowie natives
  Dialog-Fokusverhalten im echten Browser. In dieser Sitzung war kein Browser
  verbunden. DOM-Tests prüfen kein CSS-Layout; die Dialog-API ist dort simuliert.

Der Umbau ist lokal umgesetzt; es wurde dafür kein Deployment ausgelöst.

## Plattformupdates, 6. September 2026

Rechtsnews wurden aus Startseite und Administration entfernt. Der verbleibende
Startseitenbereich nutzt die volle Breite. Die vorhandenen API-Endpunkte filtern
auf Plattformupdates; Rechtsmeldungen werden auch bei direkten Schreibanfragen
abgewiesen. Gespeicherte Rechtsmeldungen, Provenienz und Audit bleiben erhalten.

Lokale Prüfung: 45 relevante Tests, TypeScript und Produktionsbuild erfolgreich;
ESLint ohne Fehler mit vier bestehenden Warnungen außerhalb dieser Änderung.
Keine Datenbankmigration und kein Deployment ausgeführt. Das Layout wurde nicht
im echten Browser geprüft.

/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Adresse, Updates, Datensicherung
import { Store } from './core.js';

Object.assign(Store, {
    getUpdateStatus: async () => {
        const res = await fetch('/api/v2/update/status', { credentials: 'same-origin' }).catch(() => null);
        // HTTP-Status wird mitgegeben, auch bei Fehlschlag -- renderUpdateStatus kann so zwischen
        // "nie konfiguriert" (503), "Updater antwortet nicht/Netzwerkproblem" (504) und einem
        // reinen Gateway-/Proxy-Fehler (502, z.B. App-Container restartet gerade) unterscheiden,
        // statt pauschal "nicht erreichbar oder nicht konfiguriert" zu melden.
        if (!res) return { httpStatus: 0 };
        const body = await res.json().catch(() => ({}));
        return { ...body, httpStatus: res.status };
    },
    // Härtung statt Entfernung der In-App-Update-Funktion: Passwort (+ TOTP bei aktiver 2FA) und
    // der zuvor angezeigte Ziel-Commit-Hash müssen mitgeschickt werden (siehe update.ts
    // requireStepUp/Commit-Pinning) -- die Oberfläche fragt beides vor dem eigentlichen Aufruf ab.
    getSystemInfo: async () => {
        const res = await fetch('/api/v2/system/info', { credentials: 'same-origin' }).catch(() => null);
        return res && res.ok ? res.json() : null;
    },
    // Systemeinstellungen > Adresse & HTTPS: Stand lesen, Adresse/Zertifikat bzw. Virenscanner aendern (mit Step-up).
    getServerSettings: async () => {
        const res = await fetch('/api/v2/server', { credentials: 'same-origin' }).catch(() => null);
        if (!res) return { httpStatus: 0 };
        const body = await res.json().catch(() => ({}));
        return { ...body, httpStatus: res.status };
    },
    saveServerSetting: async (path, data, { password, totpCode }) => {
        const res = await fetch(`/api/v2/server/${path}`, {
            method: 'PUT', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ ...data, password, totp_code: totpCode || undefined })
        }).catch(() => null);
        if (!res) return { httpStatus: 0 };
        const body = await res.json().catch(() => ({}));
        return { ...body, httpStatus: res.status };
    },
    saveServerWeb: (data, stepUp) => Store.saveServerSetting('web', data, stepUp),
    saveServerAntivirus: (enabled, stepUp) => Store.saveServerSetting('antivirus', { enabled }, stepUp),
    // Auswertung (Engine, Signaturen, Pruefungen seit dem Start, letzte Funde) und Selbsttest mit der EICAR-Testdatei.
    getAntivirusReport: async () => {
        const res = await fetch('/api/v2/server/antivirus/report', { credentials: 'same-origin' }).catch(() => null);
        return res && res.ok ? res.json().catch(() => null) : null;
    },
    runAntivirusSelfTest: async () => {
        const res = await fetch('/api/v2/server/antivirus/self-test', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: '{}' }).catch(() => null);
        if (!res) return { httpStatus: 0 };
        const body = await res.json().catch(() => ({}));
        return { ...body, httpStatus: res.status };
    },
    setUpdatePolicy: async (policy, { password, totpCode }) => {
        const res = await fetch('/api/v2/update/policy', {
            method: 'POST', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ policy, password, totp_code: totpCode || undefined })
        }).catch(() => null);
        if (!res) return { httpStatus: 0 };
        const body = await res.json().catch(() => ({}));
        return { ...body, httpStatus: res.status };
    },
    runUpdate: async (expectedCommit, password, totpCode) => {
        const res = await fetch('/api/v2/update/run', {
            method: 'POST', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ expected_commit: expectedCommit, password, totp_code: totpCode || undefined })
        }).catch(() => null);
        if (!res) return { httpStatus: 0 };
        const body = await res.json().catch(() => ({}));
        return { ...body, httpStatus: res.status };
    },
    // Unabhängig vom vollen Update-Zyklus, immer verfügbar (nicht durch "kein Update verfügbar"
    // blockiert) -- holt die Datenbank wieder auf den Schema-Stand des bereits laufenden Codes,
    // falls ein früherer Update-Lauf vor dem Migrations-Schritt abgebrochen ist.
    // Aktuellen Stand erneut ausrollen (Sicherung, Build, Datenbankabgleich, Neustart).
    runRepair: async (password, totpCode) => {
        const res = await fetch('/api/v2/update/repair', {
            method: 'POST', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ password, totp_code: totpCode || undefined })
        }).catch(() => null);
        if (!res) return { httpStatus: 0 };
        const body = await res.json().catch(() => ({}));
        return { ...body, httpStatus: res.status };
    },
    // Rollback auf den Commit, der vor dem letzten erfolgreichen In-App-Update aktiv war (siehe
    // app/scripts/updater run_rollback) -- ebenfalls mit Step-up + Commit-Pinning.
    runRollback: async (expectedCommit, password, totpCode) => {
        const res = await fetch('/api/v2/update/rollback', {
            method: 'POST', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ expected_commit: expectedCommit, password, totp_code: totpCode || undefined })
        }).catch(() => null);
        if (!res) return { httpStatus: 0 };
        const body = await res.json().catch(() => ({}));
        return { ...body, httpStatus: res.status };
    },
    createBackup: async (body) => {
        const res = await fetch('/api/v2/system/backup', {
            method: 'POST', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body)
        }).catch(() => null);
        if (!res) return { error: 'network' };
        if (res.status === 429) return { error: 'rate_limited' };
        if (!res.ok) return { error: (await res.json().catch(() => ({}))).error || 'failed' };
        const { id, name, sha256, passphrase } = await res.json().catch(() => ({}));
        if (!id || !sha256 || !passphrase) return { error: 'failed' };
        return { url: `/api/v2/system/backup/download/${encodeURIComponent(id)}`, name, hash: sha256, passphrase };
    },
    uploadBackup: async (file) => {
        const res = await fetch('/api/v2/system/backup/upload', {
            method: 'PUT', credentials: 'same-origin',
            headers: { 'content-type': 'application/octet-stream' },
            body: file
        }).catch(() => null);
        if (!res) return { error: 'network' };
        if (res.status === 429) return { error: 'rate_limited' };
        if (res.status === 413) return { error: 'backup_too_large' };
        // Antwort: Version und Herkunft aus dem Kopf der Sicherung (Warnhinweise vor dem Einspielen).
        const payload = await res.json().catch(() => ({}));
        return res.ok ? { ok: true, preview: payload } : { error: payload.error || 'failed' };
    },
    restoreBackup: async (body) => {
        const res = await fetch('/api/v2/system/backup/restore', {
            method: 'POST', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body)
        }).catch(() => null);
        if (!res) return { error: 'network' };
        if (res.status === 429) return { error: 'rate_limited' };
        const payload = await res.json().catch(() => ({}));
        return res.ok ? { ok: true, ...payload } : { error: payload.error || 'failed' };
    },
    // Externe Kopie der Datensicherungen (NAS oder eigenes Backup-Programm).
    getBackupTarget: async () => {
        const res = await fetch('/api/v2/system/backup-target', { credentials: 'same-origin' }).catch(() => null);
        if (!res) return { httpStatus: 0 };
        return { ...await res.json().catch(() => ({})), httpStatus: res.status };
    },
    saveBackupTarget: async (target, { password, totpCode }) => {
        const res = await fetch('/api/v2/system/backup-target', {
            method: 'PUT', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ target, password, totp_code: totpCode || undefined })
        }).catch(() => null);
        if (!res) return { httpStatus: 0 };
        return { ...await res.json().catch(() => ({})), httpStatus: res.status };
    },
    copyBackupNow: async ({ password, totpCode }) => {
        const res = await fetch('/api/v2/system/backup-target/copy', {
            method: 'POST', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ password, totp_code: totpCode || undefined })
        }).catch(() => null);
        if (!res) return { httpStatus: 0 };
        return { ...await res.json().catch(() => ({})), httpStatus: res.status };
    },
    discardBackupUpload: async () => {
        await fetch('/api/v2/system/backup/upload', { method: 'DELETE', credentials: 'same-origin' }).catch(() => null);
    }
});

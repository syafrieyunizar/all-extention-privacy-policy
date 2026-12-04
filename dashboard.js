(() => {
    const $ = id => document.getElementById(id);
    const core = EklaimDashboard;
    const month = $('month');
    const source = $('source');
    const message = $('message');
    const isExtension = typeof chrome !== 'undefined' && !!chrome.storage?.local;
    const publicMonth = isExtension ? null : EklaimSnapshot.fileMonth(location.pathname);
    let config = { ...EKLAIM_DASHBOARD_CONFIG };
    let session = null;
    let publishedAt = null;
    let records = [];
    let undated = false;
    let renderTimer;
    let loadVersion = 0;
    let sortKey = 'tglPulang';
    let sortDirection = 'asc';
    let patientPage = 1;
    let appliedDates = {};
    let onlyUnfinished = false;
    const selectedDoctors = new Set();
    const selectedRooms = new Set();
    let filterSignature = '';

    const today = new Date();
    month.value = publicMonth || `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}`;
    if (!isExtension && publicMonth) month.disabled = true;

    function notify(text, error = false) {
        message.textContent = text;
        message.classList.toggle('error', error);
    }

    function cell(row, value) {
        const td = document.createElement('td');
        td.textContent = value || '—';
        row.appendChild(td);
        return td;
    }

    function dateLabel(value) {
        if (!value) return '—';
        const [year, monthNumber, day] = value.split('-').map(Number);
        return new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(year, monthNumber - 1, day)));
    }

    function percent(part, total) { return total ? Math.round(part * 100 / total) : 0; }

    function filterDoctors() {
        const query = core.doctorKey($('doctor-search')?.value);
        const rows = Array.from($('doctors').children);
        let visible = 0;
        rows.forEach(row => {
            row.hidden = !!query && !row.dataset.doctorSearch.includes(query);
            if (!row.hidden) visible++;
        });
        $('doctor-count').textContent = query ? `${visible} dari ${rows.length} dokter` : `${rows.length} dokter`;
        $('doctors-empty').hidden = visible > 0;
        $('doctors-empty').textContent = rows.length && query ? 'Tidak ada dokter yang cocok dengan pencarian.' : 'Belum ada data dokter untuk periode ini.';
    }

    function chosenRecords() {
        if (!undated && !/^\d{4}-(?:0[1-9]|1[0-2])$/.test(month.value)) return [];
        return records.filter(record => undated ? !record.tglPulang : record.tglPulang?.startsWith(month.value));
    }

    function showDetails(title, list) {
        $('details-title').textContent = title;
        const body = $('details-body');
        body.replaceChildren();
        list.forEach(record => {
            const item = document.createElement('div');
            item.className = 'detail-item';
            const name = document.createElement('strong');
            name.textContent = record.nama || 'Nama belum tersedia';
            const id = document.createElement('small');
            id.textContent = `SEP ${record.sep} · RM ${record.rm || '—'} · Pulang ${dateLabel(record.tglPulang)}`;
            const note = document.createElement('p');
            note.textContent = core.noteText(record.note);
            item.append(name, id, note);
            body.appendChild(item);
        });
        $('details-dialog').showModal();
    }

    function detailButton(label, list, title) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'link-button';
        button.textContent = label;
        button.title = list.map(record => `${record.nama || record.sep}: ${core.noteText(record.note)}`).join('\n');
        button.addEventListener('click', () => showDetails(title, list));
        return button;
    }

    function badge(label, type) {
        const span = document.createElement('span');
        span.className = `status ${type}`;
        span.textContent = label;
        return span;
    }

    function resumeStatus(record) {
        if (source.value !== 'local') {
            const status = record.status === 'sudah' ? ['Sudah', 'done'] : record.status === 'belum' ? ['Belum', 'missing'] : ['Belum diperiksa', 'pending'];
            return badge(...status);
        }
        const select = document.createElement('select');
        select.className = 'status-select';
        select.setAttribute('aria-label', `Status resume ${record.nama || record.sep}`);
        [['pending', 'Belum diperiksa'], ['sudah', 'Sudah'], ['belum', 'Belum']].forEach(([value, label]) => {
            const option = document.createElement('option');
            option.value = value;
            option.textContent = label;
            select.appendChild(option);
        });
        select.value = ['sudah', 'belum'].includes(record.status) ? record.status : 'pending';
        select.addEventListener('change', async () => {
            select.disabled = true;
            try {
                await sendMessage({ action: 'dashboardCapture', record: { sep: record.sep, status: select.value } });
                notify('Status resume dashboard tersimpan di perangkat ini.');
            } catch (error) {
                select.value = record.status || 'pending';
                notify(`Status gagal disimpan: ${error.message}`, true);
                select.disabled = false;
            }
        });
        return select;
    }

    function renderDate(row, record, field) {
        const td = cell(row, dateLabel(record[field]));
        if (!record[field] && source.value === 'local') {
            const input = document.createElement('input');
            input.type = 'date';
            input.setAttribute('aria-label', `${field === 'tglMasuk' ? 'Tanggal masuk' : 'Tanggal pulang'} untuk ${record.nama || record.sep}`);
            input.addEventListener('change', async () => {
                if (!input.value) return;
                input.disabled = true;
                try {
                    await sendMessage({ action: 'dashboardCapture', record: { sep: record.sep, [field]: input.value } });
                    notify('Tanggal tersimpan di perangkat ini.');
                } catch (error) {
                    notify(`Tanggal gagal disimpan: ${error.message}`, true);
                    input.disabled = false;
                }
            });
            td.textContent = '';
            td.className = 'date-edit';
            td.appendChild(input);
        }
    }

    function render() {
        const chosen = chosenRecords();
        const groups = core.summarize(chosen);
        const done = groups.reduce((sum, item) => sum + item.done, 0);
        const complete = groups.reduce((sum, item) => sum + item.complete, 0);
        const incomplete = groups.reduce((sum, item) => sum + item.incomplete, 0);
        $('total').textContent = chosen.length;
        $('done').replaceChildren(document.createTextNode(String(done)), Object.assign(document.createElement('small'), { textContent: ` / ${chosen.length}` }));
        $('complete').replaceChildren(document.createTextNode(String(complete)), Object.assign(document.createElement('small'), { textContent: ` / ${done}` }));
        $('done-percent').textContent = `${percent(done, chosen.length)}% dari seluruh pasien`;
        $('incomplete').textContent = incomplete;
        $('doctor-count').textContent = `${groups.length} dokter`;
        const overviewBody = $('overview-doctors');
        if (overviewBody) {
            $('overview-count').textContent = `${groups.length} dokter`;
            overviewBody.replaceChildren();
            groups.forEach((group, index) => {
                const row = document.createElement('tr');
                cell(row, String(index + 1));
                cell(row, group.doctor);
                cell(row, `${group.done}/${group.total}`);
                const remaining = cell(row, String(group.total - group.done));
                if (group.total > group.done && $('only-unfinished')) {
                    const button = document.createElement('button');
                    button.type = 'button';
                    button.className = 'link-button';
                    button.textContent = String(group.total - group.done);
                    button.setAttribute('aria-label', `${button.textContent} resume belum selesai untuk ${group.doctor}`);
                    button.addEventListener('click', () => openUnfinishedPatients(group));
                    remaining.replaceChildren(button);
                }
                overviewBody.appendChild(row);
            });
            $('overview-empty').hidden = groups.length > 0;
        }
        const undatedCount = records.filter(record => !record.tglPulang).length;
        $('undated-count').textContent = undatedCount;
        $('undated').hidden = !isExtension || (!undated && undatedCount === 0);
        $('undated').setAttribute('aria-pressed', String(undated));
        $('undated').firstChild.textContent = undated ? 'Kembali ke bulan ' : 'Tanggal belum tersedia ';
        $('publish').textContent = 'Kirim ke Supabase';
        $('publish').hidden = source.value !== 'local';
        if ($('prepare-unfinished')) $('prepare-unfinished').hidden = !isExtension || source.value !== 'local' || session?.role !== 'admin';
        $('source-caption').textContent = publishedAt
            ? `Terakhir diperbarui: ${new Intl.DateTimeFormat('id-ID', { dateStyle: 'long', timeStyle: 'short' }).format(new Date(publishedAt))}. Tidak diperbarui secara realtime.`
            : source.value === 'local' ? 'Data tersimpan di perangkat. Kirim secara manual untuk memperbarui dashboard bersama.' : 'Waktu pembaruan belum tersedia. Tidak diperbarui secara realtime.';

        const doctorBody = $('doctors');
        doctorBody.replaceChildren();
        let rank = 0;
        groups.forEach(group => {
            const row = document.createElement('tr');
            row.dataset.doctorSearch = core.doctorKey(group.doctor);
            const position = group.unassigned ? 0 : ++rank;
            if (group.done < group.total) row.className = 'resume-incomplete';
            const doctorCell = cell(row, '');
            const doctorLabel = document.createElement('div');
            doctorLabel.className = 'doctor-label';
            if (position) {
                const rankBadge = document.createElement('span');
                rankBadge.className = 'rank-badge';
                rankBadge.textContent = String(position);
                rankBadge.setAttribute('aria-label', `Peringkat ${position}`);
                doctorLabel.appendChild(rankBadge);
            }
            const doctorName = document.createElement('span');
            doctorName.textContent = group.doctor;
            doctorLabel.appendChild(doctorName);
            doctorCell.replaceChildren(doctorLabel);
            const progressCell = cell(row, '');
            progressCell.className = 'progress-cell';
            const completion = group.done < group.total ? Math.min(99, percent(group.done, group.total)) : percent(group.done, group.total);
            const heading = document.createElement('div');
            heading.className = 'progress-heading';
            const fraction = document.createElement('strong');
            fraction.textContent = `${group.done} / ${group.total}`;
            const value = document.createElement('span');
            value.textContent = `${completion}% selesai`;
            heading.append(fraction, value);
            const progress = document.createElement('div');
            progress.className = 'progress';
            progress.setAttribute('role', 'progressbar');
            progress.setAttribute('aria-label', `Penyelesaian resume ${group.doctor}`);
            progress.setAttribute('aria-valuemin', '0');
            progress.setAttribute('aria-valuemax', '100');
            progress.setAttribute('aria-valuenow', String(completion));
            const bar = document.createElement('span');
            bar.style.width = `${completion}%`;
            progress.appendChild(bar);
            const outstanding = document.createElement('div');
            outstanding.className = 'resume-outstanding';
            outstanding.textContent = `Belum: ${group.notDone} / ${group.total} (${percent(group.notDone, group.total)}%)` +
                (group.unchecked ? ` · ${group.unchecked} belum diperiksa` : '');
            progressCell.replaceChildren(heading, progress, outstanding);
            const completeCell = cell(row, '');
            completeCell.className = 'file-summary';
            completeCell.dataset.label = 'Status kelengkapan berkas';
            const completeLine = document.createElement('div');
            completeLine.className = group.complete === group.total ? 'file-complete' : '';
            completeLine.textContent = `Lengkap: ${group.complete} / ${group.total}`;
            const pendingLine = document.createElement('div');
            pendingLine.className = 'file-pending';
            const pendingParts = [];
            if (group.notDone) pendingParts.push(`${group.notDone} resume belum`);
            if (group.unchecked) pendingParts.push(`${group.unchecked} resume belum diperiksa`);
            pendingLine.textContent = pendingParts.length ? `Tertunda: ${pendingParts.join(' · ')}` : group.incomplete ? 'Tertunda: ' : 'Tertunda: 0 berkas';
            const details = chosen.filter(record => (core.doctorKey(record.dpjp) || core.doctorKey('DPJP belum tersedia')) === core.doctorKey(group.doctor) && record.status === 'sudah' && !core.isComplete(record));
            if (details.length) {
                if (pendingParts.length) pendingLine.appendChild(document.createTextNode(' · '));
                pendingLine.appendChild(detailButton(`${group.incomplete} berkas bercatatan`, details, `Berkas perlu dilengkapi · ${group.doctor}`));
            }
            completeCell.replaceChildren(completeLine, pendingLine);
            doctorBody.appendChild(row);
        });
        filterDoctors();

        updateFilterOptions(chosen);
        const query = $('search').value.trim();
        const { dateFrom, dateTo } = appliedDates;
        const filtered = core.patientRows(chosen, { query, doctors: selectedDoctors, rooms: selectedRooms, sortKey, sortDirection, onlyUnfinished, ...appliedDates });
        const pageSize = Number($('patient-page-size')?.value) || filtered.length || 1;
        const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
        patientPage = Math.min(totalPages, Math.max(1, patientPage));
        const offset = (patientPage - 1) * pageSize;
        if ($('patient-page-status')) {
            $('patient-page-status').textContent = `Halaman ${patientPage} dari ${totalPages}`;
            $('patient-prev').disabled = patientPage === 1;
            $('patient-next').disabled = patientPage === totalPages;
        }
        if ($('mobile-sort')) $('mobile-sort').value = sortKey;
        if ($('mobile-direction')) $('mobile-direction').textContent = sortDirection === 'asc' ? 'Naik ↑' : 'Turun ↓';
        $('patient-result-count').textContent = `${filtered.length} dari ${chosen.length} pasien`;
        document.querySelectorAll('[data-sort-header]').forEach(header => {
            const active = header.dataset.sortHeader === sortKey;
            if (active) header.setAttribute('aria-sort', sortDirection === 'asc' ? 'ascending' : 'descending');
            else header.removeAttribute('aria-sort');
            header.querySelector('span').textContent = active ? (sortDirection === 'asc' ? '↑' : '↓') : '↕';
        });
        const body = $('patients');
        body.replaceChildren();
        filtered.slice(offset, offset + pageSize).forEach((record, index) => {
            const row = document.createElement('tr');
            cell(row, String(offset + index + 1));
            renderDate(row, record, 'tglMasuk');
            renderDate(row, record, 'tglPulang');
            cell(row, record.sep);
            const nameCell = cell(row, record.nama);
            cell(row, record.rm); cell(row, record.ruangan); cell(row, record.dpjp);
            row.className = 'patient-row';
            const details = document.createElement('button');
            details.type = 'button';
            details.className = 'patient-details-toggle';
            details.textContent = 'Rincian';
            details.setAttribute('aria-expanded', 'false');
            details.setAttribute('aria-label', `Rincian ${record.nama || record.sep}`);
            details.addEventListener('click', () => {
                const open = row.classList.toggle('patient-expanded');
                details.setAttribute('aria-expanded', String(open));
                details.textContent = open ? 'Tutup' : 'Rincian';
            });
            nameCell.appendChild(details);
            const statusCell = cell(row, '');
            statusCell.replaceChildren(resumeStatus(record));
            const noteCell = cell(row, '');
            if (core.noteText(record.note)) noteCell.replaceChildren(detailButton('Belum lengkap · Lihat catatan', [record], `Catatan · ${record.nama || record.sep}`));
            else noteCell.replaceChildren(badge(record.status === 'sudah' ? 'Lengkap' : 'Menunggu resume', record.status === 'sudah' ? 'complete' : 'pending'));
            ['No.', 'Tanggal masuk', 'Tanggal pulang', 'Nomor SEP', 'Nama', 'Nomor RM', 'Ruangan', 'DPJP', 'Resume medis', 'Kelengkapan berkas'].forEach((label, i) => { row.children[i].dataset.label = label; });
            body.appendChild(row);
        });
        $('patients-empty').hidden = filtered.length > 0;
        const otherMonths = source.value === 'local' && !undated
            ? records.filter(record => record.tglPulang && !record.tglPulang.startsWith(month.value)).length : 0;
        $('patients-empty').textContent = query || selectedDoctors.size || selectedRooms.size || onlyUnfinished || dateFrom || dateTo
            ? 'Tidak ada pasien yang cocok dengan pencarian atau filter.'
            : otherMonths && !chosen.length
                ? `Tidak ada pasien di bulan ini. Ada ${otherMonths} pasien pada bulan lain; pilih bulan tanggal pulangnya.`
                : 'Belum ada pasien pada tampilan ini. Buka resume di e-RM untuk menambah data.';
    }

    function filterDoctorChoices() {
        const search = $('doctor-filter-search');
        if (!search) return;
        const query = core.doctorKey(search.value);
        const options = $('doctor-filter-list').querySelectorAll('label');
        let visible = 0;
        for (const option of options) {
            option.hidden = !option.querySelector('input').value.includes(query);
            if (!option.hidden) visible++;
        }
        $('doctor-filter-no-match').hidden = !query || visible > 0 || !options.length;
    }

    function updateFilterOptions(chosen) {
        const collect = (field, fallback) => {
            const options = new Map();
            chosen.forEach(record => {
                const label = String(record[field] || '').trim().replace(/\s+/g, ' ') || fallback;
                const key = core.doctorKey(label);
                if (!options.has(key)) options.set(key, label);
            });
            return [...options].sort((a, b) => a[1].localeCompare(b[1], 'id'));
        };
        const doctors = collect('dpjp', 'DPJP belum tersedia');
        const rooms = collect('ruangan', 'Ruangan belum tersedia');
        const signature = JSON.stringify([doctors, rooms]);
        if (signature !== filterSignature) {
            filterSignature = signature;
            function rebuild(listId, values, selected) {
                const list = $(listId);
                list.replaceChildren();
                const available = new Set(values.map(([key]) => key));
                [...selected].forEach(key => { if (!available.has(key)) selected.delete(key); });
                values.forEach(([key, label]) => {
                    const item = document.createElement('label');
                    const input = document.createElement('input');
                    input.type = 'checkbox';
                    input.setAttribute('aria-label', label);
                    input.value = key;
                    input.checked = selected.has(key);
                    input.addEventListener('change', () => { if (input.checked) selected.add(key); else selected.delete(key); renderFirstPage(); });
                    const text = document.createElement('span');
                    text.textContent = label;
                    item.append(input, text);
                    list.appendChild(item);
                });
                if (!values.length) list.textContent = 'Tidak ada pilihan pada periode ini.';
            }
            rebuild('doctor-filter-list', doctors, selectedDoctors);
            rebuild('room-filter-list', rooms, selectedRooms);
            filterDoctorChoices();
        }
        $('doctor-filter-count').textContent = selectedDoctors.size ? `${selectedDoctors.size} dipilih` : 'Semua';
        $('room-filter-count').textContent = selectedRooms.size ? `${selectedRooms.size} dipilih` : 'Semua';
    }

    function sendMessage(payload) {
        return new Promise((resolve, reject) => chrome.runtime.sendMessage(payload, response => {
            const error = chrome.runtime.lastError?.message || response?.error;
            if (error) reject(new Error(error)); else resolve(response);
        }));
    }

    async function load(silent = false) {
        const version = ++loadVersion;
        const currentSource = source.value;
        $('refresh').disabled = true;
        try {
            let loaded;
            if (currentSource === 'local') {
                if (!isExtension || session?.role !== 'admin') throw new Error('Data perangkat hanya tersedia bagi pengelola.');
                const items = await chrome.storage.local.get(null);
                loaded = Object.entries(items)
                    .filter(([key, value]) => /^eklaim_dashboard_\d{4}R\d{7}V\d{6}$/.test(key) && value?.sep)
                    .map(([, record]) => core.resolve(record, items));
            } else {
                loaded = records;
            }
            if (version !== loadVersion) return;
            records = loaded;
            if (silent !== true) notify('');
            render();
        } catch (error) {
            if (version !== loadVersion) return;
            records = [];
            render();
            notify(`Gagal memuat data: ${error.message}`, true);
        } finally {
            if (version === loadVersion) $('refresh').disabled = false;
        }
    }

    $('prepare-unfinished')?.addEventListener('click', () => {
        if (!isExtension || source.value !== 'local' || session?.role !== 'admin') return;
        $('prepare-form').reset();
        $('prepare-summary').textContent = `Resume diperiksa untuk bulan pulang ${month.value || 'yang dipilih'}. DPJP kosong mencakup seluruh dashboard lokal.`;
        $('prepare-email').value = $('login-email').value;
        $('prepare-error').textContent = '';
        $('prepare-dialog').showModal();
    });
    $('prepare-form')?.addEventListener('submit', async event => {
        event.preventDefault();
        const form = event.currentTarget;
        const button = form.querySelector('button[type="submit"]');
        button.disabled = true;
        $('prepare-error').textContent = '';
        const selectedMonth = month.value;
        try {
            if (!isExtension || source.value !== 'local' || session?.role !== 'admin') throw new Error('Sesi pengelola atau data perangkat tidak tersedia.');
            const choices = new Set(new FormData(form).getAll('evaluation'));
            const statuses = ['belum', 'pending'].filter(status => choices.has(status));
            if (!statuses.length && !choices.has('dpjp')) throw new Error('Centang minimal satu pilihan.');
            if (statuses.length && undated) throw new Error('Kembali ke tampilan bulan pulang untuk menyiapkan daftar resume.');
            const verified = await EklaimDashboardAuth.login(config, $('prepare-email').value.trim(), $('prepare-password').value);
            if (verified.role !== 'admin') throw new Error('Akun ini bukan pengelola dashboard.');
            const items = await chrome.storage.local.get(null);
            const updates = {}, summary = [];
            if (statuses.length) {
                const current = Object.entries(items)
                    .filter(([key, value]) => /^eklaim_dashboard_\d{4}R\d{7}V\d{6}$/.test(key) && key === `eklaim_dashboard_${value?.sep}`)
                    .map(([, record]) => core.resolve(record, items));
                const patients = core.unfinishedForMonth(current, selectedMonth, statuses);
                if (patients.length) {
                    if (items.eklaim_pending_dashboard_unfinished?.length) throw new Error('Masih ada daftar dashboard yang belum diproses di e-RM. Selesaikan daftar tersebut dahulu.');
                    updates.eklaim_pending_dashboard_unfinished = patients;
                }
                summary.push(`${patients.length} pasien evaluasi resume`);
            }
            if (choices.has('dpjp')) {
                const patients = core.missingDpjpPatients(items).map(({ sep }) => ({ sep }));
                updates.eklaim_pending_dashboard_dpjp = patients;
                summary.push(`${patients.length} SEP dengan DPJP kosong`);
            }
            if (Object.keys(updates).length) await chrome.storage.local.set(updates);
            $('prepare-dialog').close();
            notify(`Disiapkan: ${summary.join(' dan ')}. Buka daftar e-RM pada periode yang sesuai, lalu pilih Cek Resume.`);
        } catch (error) { $('prepare-error').textContent = error.message; }
        finally { $('prepare-password').value = ''; button.disabled = false; }
    });

    $('publish').addEventListener('click', () => {
        if (session?.role !== 'admin') { notify('Hanya pengelola yang dapat mengirim data.', true); return; }
        if (undated) { notify('Isi tanggal pulang agar pasien dapat diterbitkan berdasarkan bulan.', true); return; }
        try { EklaimSnapshot.monthCode(month.value); } catch (error) { notify(error.message, true); return; }
        if (!chosenRecords().length) { notify('Tidak ada data dalam periode ini untuk dikirim.'); return; }
        $('publish-error').textContent = '';
        $('publish-password').value = '';
        $('publish-new-password').value = '';
        $('publish-confirm-password').value = '';
        $('publish-dialog').showModal();
    });
    $('publish-form').addEventListener('submit', async event => {
        event.preventDefault();
        const button = event.currentTarget.querySelector('button[type="submit"]');
        button.disabled = true;
        $('publish-error').textContent = '';
        try {
            const password = $('publish-password').value;
            const nextPassword = EklaimSnapshot.publishPassword(password, $('publish-new-password').value, $('publish-confirm-password').value);
            const selectedMonth = month.value;
            const code = EklaimSnapshot.monthCode(selectedMonth);
            const current = await EklaimDashboardAuth.publish(config, session, { action: 'read', month: selectedMonth });
            const previous = current.snapshot ? EklaimSnapshot.validateMonth(await EklaimSnapshot.decrypt(current.snapshot, password), selectedMonth) : { records: [] };
            const fields = ['sep', 'rm', 'nama', 'ruangan', 'dpjp', 'tglMasuk', 'tglPulang', 'status', 'note'];
            const selected = chosenRecords().map(record => Object.fromEntries(fields.map(field => [field, record[field] ?? ''])));
            const snapshot = EklaimSnapshot.merge(previous.records, selected, new Date().toISOString(), selectedMonth);
            const encrypted = await EklaimSnapshot.encrypt(snapshot, nextPassword);
            await EklaimDashboardAuth.publish(config, session, { action: 'write', month: selectedMonth, sha: current.sha, snapshot: encrypted });
            publishedAt = snapshot.updatedAt;
            const link = `https://syafrieyunizar.github.io/all-extention-privacy-policy/dashboard-${code}.html`;
            $('published-url').href = link;
            $('published-url').textContent = link;
            $('published-link').hidden = false;
            $('publish-dialog').close();
            render();
            notify(`${selected.length} pasien diterbitkan. Dashboard publik akan menampilkan snapshot setelah GitHub Pages selesai memperbarui halaman.`);
        } catch (error) { $('publish-error').textContent = `Gagal menerbitkan: ${error.message}`; }
        finally { $('publish-password').value = ''; $('publish-new-password').value = ''; $('publish-confirm-password').value = ''; button.disabled = false; }
    });

    function openUnfinishedPatients(group) {
        selectedDoctors.clear();
        selectedDoctors.add(core.doctorKey(group.doctor));
        selectedRooms.clear();
        filterSignature = '';
        if ($('doctor-filter-search')) $('doctor-filter-search').value = '';
        $('search').value = '';
        appliedDates = {};
        for (const id of ['date-from', 'date-to']) if ($(id)) $(id).value = '';
        if ($('date-error')) $('date-error').textContent = '';
        onlyUnfinished = true;
        $('only-unfinished').checked = true;
        const pageSize = $('patient-page-size');
        const remaining = group.total - group.done;
        if (pageSize && Number(pageSize.value) < remaining) {
            const sizes = Array.from(pageSize.options, option => option.value);
            pageSize.value = sizes.find(size => Number(size) >= remaining) || sizes.at(-1);
        }
        showView('patients');
        renderFirstPage();
        $('patients-heading').focus();
    }

    function showView(view) {
        if ($('overview-view')) $('overview-view').hidden = view !== 'overview';
        $('doctors-view').hidden = view !== 'doctors';
        $('patients-view').hidden = view !== 'patients';
        for (const [id, active] of [['nav-overview', view === 'overview'], ['nav-doctors', view === 'doctors'], ['nav-patients', view === 'patients']]) {
            const button = $(id);
            if (!button) continue;
            button.classList.toggle('active', active);
            if (active) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current');
        }
    }
    $('nav-overview')?.addEventListener('click', () => showView('overview'));
    $('nav-doctors').addEventListener('click', () => showView('doctors'));
    $('nav-patients').addEventListener('click', () => showView('patients'));
    document.querySelectorAll('[data-sort]').forEach(button => button.addEventListener('click', () => {
        if (sortKey === button.dataset.sort) sortDirection = sortDirection === 'asc' ? 'desc' : 'asc';
        else { sortKey = button.dataset.sort; sortDirection = 'asc'; }
        render();
    }));
    document.querySelectorAll('[data-clear-filter]').forEach(button => button.addEventListener('click', () => {
        const doctors = button.dataset.clearFilter === 'doctor';
        (doctors ? selectedDoctors : selectedRooms).clear();
        const list = $(doctors ? 'doctor-filter-list' : 'room-filter-list');
        list.querySelectorAll('input').forEach(input => { input.checked = false; });
        if (doctors && $('doctor-filter-search')) {
            $('doctor-filter-search').value = '';
            filterDoctorChoices();
        }
        renderFirstPage();
    }));

    function renderFirstPage() {
        patientPage = 1;
        render();
    }

    month.addEventListener('change', () => { undated = false; $('published-link').hidden = true; publishedAt = null; renderFirstPage(); });
    source.addEventListener('change', () => { undated = false; patientPage = 1; load(); });
    $('search').addEventListener('input', renderFirstPage);
    $('only-unfinished')?.addEventListener('change', event => {
        onlyUnfinished = event.currentTarget.checked;
        renderFirstPage();
    });
    $('doctor-search')?.addEventListener('input', filterDoctors);
    $('doctor-filter-search')?.addEventListener('input', filterDoctorChoices);
    $('date-filter')?.addEventListener('submit', event => {
        event.preventDefault();
        const dateFrom = $('date-from').value;
        const dateTo = $('date-to').value;
        if (dateFrom && dateTo && dateFrom > dateTo) {
            $('date-error').textContent = 'Tanggal awal harus sebelum atau sama dengan tanggal akhir.';
            return;
        }
        $('date-error').textContent = '';
        appliedDates = { dateField: $('date-field').value, dateFrom, dateTo };
        renderFirstPage();
    });
    $('date-clear')?.addEventListener('click', () => {
        $('date-from').value = '';
        $('date-to').value = '';
        $('date-error').textContent = '';
        appliedDates = {};
        renderFirstPage();
    });
    $('patient-page-size')?.addEventListener('change', renderFirstPage);
    $('patient-prev')?.addEventListener('click', () => { patientPage--; render(); });
    $('patient-next')?.addEventListener('click', () => { patientPage++; render(); });
    $('mobile-sort')?.addEventListener('change', () => { sortKey = $('mobile-sort').value; sortDirection = 'asc'; render(); });
    $('mobile-direction')?.addEventListener('click', () => { sortDirection = sortDirection === 'asc' ? 'desc' : 'asc'; render(); });
    $('undated').addEventListener('click', () => { undated = !undated; renderFirstPage(); });
    $('refresh').addEventListener('click', load);
    document.querySelectorAll('.close-dialog').forEach(button => button.addEventListener('click', () => button.closest('dialog').close()));

    if (isExtension && $('open-staff-login')) {
        const staffDialog = $('staff-login-dialog');
        const adminDialog = $('staff-admin-dialog');
        const resetDialog = $('staff-reset-dialog');
        const staffError = $('staff-login-error');
        const settingsError = $('settings-error');
        const settingsStatus = $('settings-status');
        const connection = $('staff-connection');
        const adminError = $('staff-admin-error');
        const adminStatus = $('staff-admin-status');
        const staffMessage = async (action, fields = {}) => {
            const reply = await chrome.runtime.sendMessage({ action, ...fields });
            if (!reply || reply.error) throw new Error(reply?.error || 'Muat ulang ekstensi lalu coba lagi.');
            return reply.data;
        };
        const updateStaffStatus = ({ login, displayName }) => {
            const label = displayName && displayName !== login ? `${displayName} (${login})` : login;
            $('staff-session-status').textContent = label ? `Sesi perangkat ini: ${label}` : 'Masuk untuk sinkronisasi E-Klaim dan e-RM.';
            $('staff-logout').hidden = !login;
            $('staff-login-form').hidden = !!login;
        };
        const openStaffLogin = async () => {
            staffError.textContent = '';
            settingsError.textContent = '';
            settingsStatus.textContent = '';
            $('settings-form').reset();
            staffDialog.showModal();
            try {
                const settings = await chrome.storage.local.get(['eklaim_supabase_url', 'eklaim_supabase_key', 'eklaim_encryption_password', 'eklaim_dashboard_admin_email']);
                $('settings-url').value = settings.eklaim_supabase_url || '';
                $('settings-key').value = settings.eklaim_supabase_key || '';
                $('settings-password').value = settings.eklaim_encryption_password || '';
                $('settings-admin-email').value = settings.eklaim_dashboard_admin_email || '';
                connection.open = !settings.eklaim_supabase_url || !settings.eklaim_supabase_key;
                updateStaffStatus(await staffMessage('staffStatus'));
            } catch (error) { staffError.textContent = error.message; }
        };
        $('open-staff-login').hidden = false;
        $('staff-controls').hidden = false;
        $('open-staff-login').addEventListener('click', openStaffLogin);
        $('apply-settings-import').addEventListener('click', () => {
            settingsError.textContent = '';
            settingsStatus.textContent = '';
            try {
                const imported = JSON.parse(atob($('settings-import').value.trim()));
                if (typeof imported?.url !== 'string' || !imported.url.trim() || typeof imported.key !== 'string' || !imported.key.trim()) throw new Error();
                $('settings-url').value = imported.url;
                $('settings-key').value = imported.key;
                $('settings-import').value = '';
                settingsStatus.textContent = 'Klik Simpan pengaturan untuk memakai konfigurasi ini.';
            } catch (_) { settingsError.textContent = 'Teks konfigurasi tidak valid.'; }
        });
        $('copy-settings').addEventListener('click', async () => {
            settingsError.textContent = '';
            settingsStatus.textContent = '';
            const url = $('settings-url').value.trim();
            const key = $('settings-key').value.trim();
            try {
                if (!url || !key) throw new Error('Isi Supabase URL dan Anon Key terlebih dahulu.');
                await navigator.clipboard.writeText(btoa(JSON.stringify({ url, key })));
                settingsStatus.textContent = 'Teks konfigurasi tersalin.';
            } catch (error) { settingsError.textContent = error.message; }
        });
        $('settings-form').addEventListener('submit', async event => {
            event.preventDefault();
            const button = event.currentTarget.querySelector('button[type="submit"]');
            button.disabled = true;
            settingsError.textContent = '';
            settingsStatus.textContent = '';
            const url = $('settings-url').value.trim().replace(/\/$/, '');
            const key = $('settings-key').value.trim();
            const email = $('settings-admin-email').value.trim();
            try {
                if (!!url !== !!key) throw new Error('Isi URL dan Anon Key, atau kosongkan keduanya.');
                if (url) {
                    const parsed = new URL(url);
                    if (parsed.protocol !== 'https:' || parsed.pathname !== '/' || parsed.search || parsed.hash || parsed.username || parsed.password) throw new Error('URL Supabase harus berupa alamat HTTPS proyek.');
                    const origins = [`${parsed.origin}/*`];
                    if (!await chrome.permissions.contains({ origins }) && !await chrome.permissions.request({ origins })) throw new Error('Izin akses alamat Supabase belum diberikan.');
                }
                await chrome.storage.local.set({
                    eklaim_supabase_url: url, eklaim_supabase_key: key,
                    eklaim_encryption_password: $('settings-password').value,
                    eklaim_dashboard_admin_email: email
                });
                config = { url, key };
                $('login-email').value = email;
                updateStaffStatus(await staffMessage('staffStatus'));
                settingsStatus.textContent = 'Pengaturan berhasil disimpan.';
            } catch (error) { settingsError.textContent = error.message; }
            finally { button.disabled = false; }
        });
        const submit = (form, output, callback) => form.addEventListener('submit', async event => {
            event.preventDefault();
            const button = form.querySelector('button[type="submit"]');
            const password = form.querySelector('input[type="password"]');
            button.disabled = true;
            output.textContent = '';
            try { await callback(); }
            catch (error) { output.textContent = error.message; }
            finally { password.value = ''; button.disabled = false; }
        });
        submit($('staff-login-form'), staffError, async () => {
            updateStaffStatus(await staffMessage('staffLogin', {
                username: $('staff-login-name').value,
                password: $('staff-login-password').value
            }));
        });
        $('staff-logout').addEventListener('click', async event => {
            const button = event.currentTarget;
            button.disabled = true;
            staffError.textContent = '';
            try { await staffMessage('staffLogout'); updateStaffStatus({ login: '' }); }
            catch (error) { staffError.textContent = error.message; }
            finally { button.disabled = false; }
        });

        const manage = payload => EklaimDashboardAuth.cloud(config, session, 'manage-staff', {
            method: 'POST', body: JSON.stringify(payload)
        }, '/functions/v1/');
        let resetUsername;
        const refreshAccounts = async () => {
            const list = $('staff-list');
            list.replaceChildren();
            const accounts = await manage({ action: 'list' });
            if (!accounts.length) list.textContent = 'Belum ada akun petugas.';
            for (const { display_name, username, active } of accounts) {
                const row = document.createElement('div');
                row.className = 'detail-item';
                const label = document.createElement('p');
                label.textContent = `${display_name} (${username}) · ${active ? 'Aktif' : 'Nonaktif'}`;
                row.append(label);
                if (active) {
                    const buttons = document.createElement('div');
                    buttons.className = 'controls';
                    const reset = document.createElement('button');
                    reset.className = 'button secondary';
                    reset.textContent = 'Reset password';
                    reset.addEventListener('click', () => {
                        resetUsername = username;
                        $('staff-reset-user').textContent = username;
                        $('staff-reset-error').textContent = '';
                        resetDialog.showModal();
                    });
                    const disable = document.createElement('button');
                    disable.className = 'button secondary';
                    disable.textContent = 'Nonaktifkan';
                    disable.addEventListener('click', async () => {
                        if (!confirm(`Nonaktifkan akses ${username} di semua perangkat?`)) return;
                        disable.disabled = true;
                        adminError.textContent = '';
                        try {
                            await manage({ action: 'disable', username });
                            adminStatus.textContent = 'Akses petugas dinonaktifkan.';
                            await refreshAccounts();
                        } catch (error) { adminError.textContent = error.message; }
                        finally { disable.disabled = false; }
                    });
                    buttons.append(reset, disable);
                    row.append(buttons);
                }
                list.append(row);
            }
        };
        $('open-staff-admin').addEventListener('click', async () => {
            if (session?.role !== 'admin') return;
            adminError.textContent = '';
            adminStatus.textContent = 'Memuat akun petugas…';
            adminDialog.showModal();
            try { await refreshAccounts(); }
            catch (error) { adminError.textContent = error.message; }
            finally { adminStatus.textContent = ''; }
        });
        submit($('staff-create-form'), adminError, async () => {
            await manage({
                action: 'create', username: $('staff-create-username').value,
                name: $('staff-create-name').value, password: $('staff-create-password').value
            });
            $('staff-create-form').reset();
            adminStatus.textContent = 'Akun petugas dibuat.';
            await refreshAccounts();
        });
        submit($('staff-reset-form'), $('staff-reset-error'), async () => {
            await manage({ action: 'reset', username: resetUsername, password: $('staff-reset-password').value });
            resetDialog.close();
            adminStatus.textContent = 'Password baru disimpan.';
        });
        for (const dialog of [staffDialog, adminDialog, resetDialog]) {
            dialog.addEventListener('close', () => { dialog.querySelector('input[type="password"]').value = ''; });
        }
    }

    async function offerBrowserSave(email, password) {
        if (typeof PasswordCredential !== 'function' || !navigator.credentials?.store) return;
        try { await navigator.credentials.store(new PasswordCredential({ id: email, password })); } catch (_) { /* Browser can decline password storage. */ }
    }

    const publicSessionKey = `eklaim_public_session_${publicMonth}`;
    async function readPublicSnapshot() {
        const response = await fetch(`dashboard-${EklaimSnapshot.monthCode(publicMonth)}.json`, { cache: 'no-store', credentials: 'omit' });
        if (!response.ok) throw new Error(response.status === 404 ? 'Dashboard belum diterbitkan.' : 'Snapshot dashboard tidak dapat dimuat.');
        return response.json();
    }
    function clearPublicSession() {
        try { sessionStorage.removeItem(publicSessionKey); } catch (_) { /* Storage may be disabled. */ }
    }
    async function showPublicSnapshot(snapshot) {
        const checked = EklaimSnapshot.validateMonth(snapshot, publicMonth);
        records = checked.records;
        publishedAt = checked.updatedAt;
        source.value = 'shared';
        $('dashboard-shell').hidden = false;
        $('login-screen').hidden = true;
        await load();
    }

    $('login-form').addEventListener('submit', async event => {
        event.preventDefault();
        const button = event.currentTarget.querySelector('button[type="submit"]');
        button.disabled = true;
        $('login-error').textContent = 'Sedang membuka dashboard, mohon tunggu…';
        try {
            if (isExtension) {
                session = await EklaimDashboardAuth.login(config, $('login-email').value.trim(), $('login-password').value);
                if (session.role !== 'admin') { session = null; throw new Error('Akun ini bukan pengelola dashboard.'); }
                await offerBrowserSave($('login-email').value.trim(), $('login-password').value);
                source.value = 'local';
            } else {
                if (!publicMonth) throw new Error('Gunakan tautan dashboard untuk bulan yang diterbitkan pengelola.');
                const unlocked = await EklaimSnapshot.unlockSession(await readPublicSnapshot(), $('login-password').value);
                EklaimSnapshot.validateMonth(unlocked.result, publicMonth);
                try { sessionStorage.setItem(publicSessionKey, JSON.stringify(unlocked.session)); } catch (_) { /* Login remains available without session storage. */ }
                await showPublicSnapshot(unlocked.result);
                return;
            }
            $('dashboard-shell').hidden = false;
            $('login-screen').hidden = true;
            await load();
        } catch (error) { $('login-error').textContent = error.message; }
        finally { $('login-password').value = ''; button.disabled = false; }
    });
    $('logout').addEventListener('click', () => {
        if (!isExtension) clearPublicSession();
        session = null; records = []; publishedAt = null; loadVersion++; render();
        $('dashboard-shell').hidden = true; $('login-screen').hidden = false;
    });


    if (isExtension) chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local' || source.value !== 'local') return;
        if (!Object.keys(changes).some(key => /^eklaim_(dashboard_|sepdata_|sepmap_|note_)/.test(key))) return;
        clearTimeout(renderTimer);
        renderTimer = setTimeout(() => load(true), 150);
    });
    if (isExtension) {
        const sepToggle = $('dashboard-sep-toggle');
        const setSepToggle = enabled => {
            sepToggle.textContent = enabled ? 'Tanda SEP: Nyala' : 'Tanda SEP: Mati';
            sepToggle.setAttribute('aria-pressed', String(enabled));
        };
        sepToggle.hidden = false;
        let sepSettingRevision = 0;
        chrome.storage.onChanged.addListener((changes, area) => {
            if (area === 'local' && changes.eklaim_dashboard_sep_highlight) {
                sepSettingRevision++;
                setSepToggle(changes.eklaim_dashboard_sep_highlight.newValue === true);
            }
        });
        chrome.storage.local.get('eklaim_dashboard_sep_highlight').then(settings => {
            if (!sepSettingRevision) setSepToggle(settings.eklaim_dashboard_sep_highlight === true);
        });
        sepToggle.addEventListener('click', async () => {
            sepToggle.disabled = true;
            try { await chrome.storage.local.set({ eklaim_dashboard_sep_highlight: sepToggle.getAttribute('aria-pressed') !== 'true' }); }
            catch (error) { notify(`Pengaturan tanda SEP gagal disimpan: ${error.message}`, true); }
            finally { sepToggle.disabled = false; }
        });
        $('login-email-label').hidden = false;
        $('login-email').required = true;
        $('login-caption').textContent = 'Masuk sebagai pengelola untuk membuka dashboard perangkat.';
        chrome.storage.local.get(['eklaim_supabase_url', 'eklaim_supabase_key', 'eklaim_dashboard_admin_email']).then(settings => {
            config = { url: settings.eklaim_supabase_url || '', key: settings.eklaim_supabase_key || '' };
            if (!$('login-email').value && settings.eklaim_dashboard_admin_email) $('login-email').value = settings.eklaim_dashboard_admin_email;
        });
    } else {
        $('refresh').hidden = true;
        $('publish').hidden = true;
        $('undated').hidden = true;
        if (publicMonth) {
            let saved;
            try { saved = JSON.parse(sessionStorage.getItem(publicSessionKey) || 'null'); } catch (_) { clearPublicSession(); }
            if (saved) {
                const button = $('login-form').querySelector('button[type="submit"]');
                button.disabled = true;
                $('login-error').textContent = 'Sedang membuka dashboard, mohon tunggu…';
                (async () => {
                    try { await showPublicSnapshot(await EklaimSnapshot.restoreSession(await readPublicSnapshot(), saved)); }
                    catch (_) { clearPublicSession(); $('login-error').textContent = 'Sesi tidak dapat dilanjutkan. Masukkan password kembali.'; }
                    finally { button.disabled = false; }
                })();
            }
        }
    }
})();

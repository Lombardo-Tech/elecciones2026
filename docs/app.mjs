import { demo, election } from "./config.mjs";
import { openStore } from "./store.mjs";

const $ = (id) => document.getElementById(id);
const number = new Intl.NumberFormat("es-EC");
const percent = new Intl.NumberFormat("es-EC", { style: "percent", maximumFractionDigits: 1 });
const capture = new URLSearchParams(location.search).get("vista") === "captura";
let offices = [...new Set(election.contests.map(({ office }) => office))];
let prefectureEnabled = true;
let settingsReady = false;
let candidateDetail;
let office = offices[0];
let records = {};
let ready = false;
let loadedRevision = 0;
let dirty = false;
let saving = false;
let allowed = demo;
let store;

function element(tag, content, className) {
  const node = document.createElement(tag);
  node.textContent = content;
  if (className) node.className = className;
  return node;
}

function options(id, entries) {
  const select = $(id);
  select.replaceChildren(...entries.map(([value, label]) => new Option(label, value)));
  setSelectValue(select, select.value);
}

function setSelectValue(select, value) {
  select.value = value;
  if (window.jQuery?.fn.select2) window.jQuery(select).trigger("change.select2");
}

function onSelect(select, handler) {
  if (window.jQuery?.fn.select2) window.jQuery(select).off("change.capture").on("change.capture", handler);
  else select.onchange = handler;
}

function setupSelect2() {
  const jquery = window.jQuery;
  if (!jquery?.fn.select2) return;
  for (const select of document.querySelectorAll("select")) {
    select.classList.add("select2");
    const parent = select.closest("dialog") ?? document.body;
    jquery(select).select2({
      width: select.id === "station-code" ? "13rem" : "100%",
      dropdownParent: jquery(parent),
      minimumResultsForSearch: 0,
      language: { noResults: () => "Sin coincidencias", searching: () => "Buscando…" },
    });
    const label = select.closest("label");
    const selection = select.nextElementSibling?.querySelector(".select2-selection");
    label?.addEventListener("click", (event) => {
      // A wrapping label otherwise activates the original select on click.
      event.preventDefault();
      if (!select.disabled && !event.target.closest(".select2-container")) selection?.focus();
    });
  }
}

function contestsFor(selectedOffice) {
  return election.contests.filter((contest) => contest.office === selectedOffice);
}

function fillScopes(id, selectedOffice) {
  options(id, contestsFor(selectedOffice).map(({ id, scope }) => [id, scope]));
}

function contestFor(select) {
  return election.contests.find(({ id }) => id === $(select).value);
}

function recordId(contest, index) {
  return `${contest.id}_${demo ? Number(index) + 1 : index.toUpperCase()}`;
}

function countsFor(contest) {
  return [...contest.candidates, ["blank", "Votos blancos"], ["null", "Votos nulos"]];
}

function renderTabs() {
  $("tabs").replaceChildren(...offices.map((name) => {
    const button = element("button", name);
    button.setAttribute("aria-pressed", String(office === name));
    button.onclick = () => {
      office = name;
      fillScopes("scope", office);
      renderTabs();
      renderDashboard();
      $("tabs").querySelector("[aria-pressed=true]").focus();
    };
    return button;
  }));
}

function applyCaptureSettings(enabled) {
  if (!settingsReady) {
    settingsReady = true;
    $("prefecture-enabled").disabled = false;
    $("save-settings").disabled = false;
  }
  setSelectValue($("prefecture-enabled"), enabled ? "yes" : "no");
  if (prefectureEnabled === enabled) return;
  prefectureEnabled = enabled;
  if (!enabled && candidateDetail?.contest.id === "prefectura-norte") $("candidate-detail").close();
  offices = [...new Set(election.contests
    .filter(({ id }) => enabled || id !== "prefectura-norte")
    .map(({ office }) => office))];

  if (capture) {
    const previous = $("capture-office").value;
    const next = offices.includes(previous) ? previous : offices[0];
    options("capture-office", offices.map((name) => [name, name]));
    setSelectValue($("capture-office"), next);
    if (next !== previous) {
      fillScopes("capture-scope", next);
      fillStations();
    }
  } else {
    if (!offices.includes(office)) {
      office = offices[0];
      fillScopes("scope", office);
    }
    renderTabs();
    renderDashboard();
  }
}

function renderComposition(valid, blank, invalid) {
  const total = valid + blank + invalid;
  const validEnd = total ? valid / total * 100 : 0;
  const blankEnd = total ? (valid + blank) / total * 100 : 0;
  const donut = $("vote-donut");
  donut.classList.toggle("has-votes", total > 0);
  donut.style.setProperty("--valid-end", `${validEnd}%`);
  donut.style.setProperty("--blank-end", `${blankEnd}%`);
  $("vote-total").textContent = number.format(total);
  const groups = [
    ["valid", "Válidos", valid],
    ["blank", "Blancos", blank],
    ["invalid", "Nulos", invalid],
  ];
  $("vote-breakdown").replaceChildren(...groups.map(([kind, label, count]) => {
    const row = element("li", "", `vote-${kind}`);
    row.append(
      element("span", label, "vote-label"),
      element("strong", number.format(count)),
      element("span", total ? percent.format(count / total) : "—", "vote-share"),
    );
    return row;
  }));
}

function candidateStationStatus(contest, candidateId, record) {
  if (!record) return ["pending", "Sin acta"];
  const votes = contest.candidates.map(([id]) => {
    const value = record.votes?.[id];
    return Number.isInteger(value) && value >= 0 && value <= 1000000 ? value : 0;
  });
  const highest = Math.max(...votes);
  if (!highest) return ["pending", "Sin votos válidos"];
  const own = votes[contest.candidates.findIndex(([id]) => id === candidateId)];
  if (own !== highest) return ["lost", "Perdida"];
  return votes.filter((value) => value === highest).length > 1 ? ["tied", "Empate"] : ["won", "Ganada"];
}

function renderCandidateStations() {
  const detail = candidateDetail;
  if (!detail || !$("candidate-detail").open) return;
  const { contest, candidateId, places, stations, error } = detail;
  const content = $("candidate-stations");
  if (!places?.length) {
    content.replaceChildren(element("p", error ? "No se pudieron cargar los recintos."
      : places ? "Aún no hay recintos registrados." : "Cargando recintos…", "chart-empty"));
    return;
  }
  content.replaceChildren(...places.map(({ alias, name }) => {
    const card = element("section", "", "station-card");
    const items = stations.get(alias);
    const head = element("div", "", "station-card-head");
    head.append(element("h3", name));
    card.append(head);
    if (!items?.length) {
      card.append(element("p", items === null ? "No se pudieron cargar las juntas."
        : items ? "Este recinto aún no tiene juntas registradas." : "Cargando juntas…"));
      return card;
    }
    const grid = element("ul", "", "station-grid");
    let wins = 0;
    for (const code of items) {
      const key = demo ? Number(code) : `${alias}-${code}`;
      const [kind, status] = candidateStationStatus(contest, candidateId, records[recordId(contest, key)]);
      if (kind === "won") wins += 1;
      const label = demo ? String(Number(code) + 1).padStart(3, "0") : code;
      const tile = element("li", "", kind);
      tile.append(element("strong", label), element("small", status));
      grid.append(tile);
    }
    head.append(element("span", `${wins} de ${items.length} ganadas`, "rank-score"));
    card.append(grid);
    return card;
  }));
}

function openCandidate(contest, candidateId, label) {
  const detail = { contest, candidateId, places: undefined, stations: new Map(), subscriptions: new Map() };
  candidateDetail = detail;
  const dialog = $("candidate-detail");
  $("candidate-office").textContent = `${contest.office} · ${contest.scope}`;
  $("candidate-title").textContent = label;
  dialog.showModal();
  dialog.scrollTop = 0;
  if (demo) {
    detail.places = [{ alias: "demo", name: "Recinto de demostración" }];
    detail.stations.set("demo", contest.stations.map((_, index) => String(index)));
  } else {
    detail.stopPlaces = store.watchPollingPlaces((places) => {
      if (candidateDetail !== detail) return;
      detail.places = orderedPollingPlaces(places);
      const aliases = new Set(places.map(({ alias }) => alias));
      for (const [alias, stop] of detail.subscriptions) {
        if (!aliases.has(alias)) {
          stop();
          detail.subscriptions.delete(alias);
          detail.stations.delete(alias);
        }
      }
      for (const { alias } of places) {
        if (detail.subscriptions.has(alias)) continue;
        detail.subscriptions.set(alias, store.watchStations(alias, (codes) => {
          detail.stations.set(alias, [...codes].sort((a, b) => a.localeCompare(b, "es", { numeric: true })));
          if (candidateDetail === detail) renderCandidateStations();
        }, () => {
          detail.stations.set(alias, null);
          if (candidateDetail === detail) renderCandidateStations();
        }));
      }
      renderCandidateStations();
    }, () => {
      detail.error = true;
      detail.places = [];
      if (candidateDetail === detail) renderCandidateStations();
    });
  }
  renderCandidateStations();
}

function renderDashboard() {
  if (!ready) return;
  const contest = contestFor("scope");
  $("results-heading").textContent = contest.office;
  $("results-scope").textContent = contest.scope;
  const report = demo
    ? contest.stations.map((_, index) => records[recordId(contest, index)]).filter(Boolean)
    : Object.entries(records).filter(([id]) => id.startsWith(`${contest.id}_`)).map(([, record]) => record);
  const candidates = contest.candidates;
  const totals = Object.fromEntries(countsFor(contest).map(([id]) => [
    id,
    report.reduce((sum, record) => {
      const value = record.votes[id];
      return sum + (Number.isInteger(value) && value >= 0 && value <= 1000000 ? value : 0);
    }, 0),
  ]));
  const valid = candidates.reduce((sum, [id]) => sum + totals[id], 0);
  renderComposition(valid, totals.blank, totals.null);
  const metrics = [
    ["Actas registradas", number.format(report.length)],
    ...(demo ? [["Avance de carga", percent.format(report.length / contest.stations.length)]] : []),
    ["Votos válidos", number.format(valid)],
    ["Votos blancos", number.format(totals.blank)],
    ["Votos nulos", number.format(totals.null)],
  ];
  $("stats").replaceChildren(...metrics.map(([label, value]) => {
    const card = element("div", "", "stat");
    card.append(element("span", label), element("strong", value));
    return card;
  }));
  const updated = report.reduce((latest, item) => Math.max(latest, item.updatedAt ?? 0), 0);
  $("updated").textContent = updated ? `Última carga: ${new Date(updated).toLocaleString("es-EC")}` : "";
  const ranking = candidates
    .map(([id, name]) => {
      const share = valid ? totals[id] / valid : 0;
      const item = element("div", "", "rank");
      const line = element("div", "", "rank-line");
      const details = contest.members[id];
      const label = details?.label ?? name;
      const inline = details?.groups.length === 1 ? details.groups[0] : "";
      const value = valid ? `${number.format(totals[id])} votos · ${percent.format(share)}` : report.length ? "0 votos" : "—";
      const heading = element("div", "", "rank-heading");
      item.tabIndex = 0;
      item.setAttribute("role", "button");
      item.setAttribute("aria-label", `Ver juntas de ${label}`);
      item.setAttribute("aria-haspopup", "dialog");
      item.onclick = () => openCandidate(contest, id, label);
      item.onkeydown = (event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        if (!event.repeat) item.click();
      };
      heading.append(element("strong", label));
      if (inline) heading.append(element("span", ` · ${inline}`, "rank-inline"));
      line.append(heading, element("span", value, "rank-score"));
      const bar = document.createElement("progress");
      bar.setAttribute("aria-label", `Porcentaje de votos válidos para ${name}`);
      bar.max = 1;
      bar.value = share;
      item.append(line);
      if (details?.groups.length > 1) {
        const members = element("ol", "", "rank-members");
        members.append(...details.groups.map((group) => element("li", group)));
        item.append(members);
      }
      item.append(bar);
      return item;
    });
  if (!report.length) {
    ranking.unshift(element("p", "Aún no hay actas para esta circunscripción.", "chart-empty"));
  }
  $("ranking").replaceChildren(...ranking);
  renderCandidateStations();
}

function fillStations() {
  const contest = contestFor("capture-scope");
  options("station", contest.stations.map((name, index) => [String(index), name]));
  loadEntry();
}

function currentRecord() {
  return records[recordId(contestFor("capture-scope"), stationCode())];
}

function stationCode() {
  if (demo) return $("station").value;
  const place = selectedPlace();
  const code = $("station-code").value;
  return place && code ? `${place.alias}-${code}` : "";
}

let pollingPlaces = [];
let stationAlias;
let stopStations;

function placeOption({ name, alias }) {
  return `${name} (${alias})`;
}

function selectedPlace() {
  return pollingPlaces.find(({ alias }) => alias === $("polling-place").value);
}

function syncPlaceSelection() {
  const place = selectedPlace();
  $("station-prefix").hidden = !place;
  $("station-prefix").textContent = place ? `${place.alias}-` : "";
  if (stationAlias === place?.alias && stopStations) return;
  stopStations?.();
  stopStations = undefined;
  stationAlias = place?.alias;
  options("station-code", [["", place ? "Cargando juntas…" : "Selecciona el recinto"]]);
  $("station-code").disabled = true;
  if (!place) return;
  stopStations = store.watchStations(place.alias, (codes) => {
    if (stationAlias !== place.alias) return;
    const current = $("station-code").value;
    const entries = codes.sort((a, b) => a.localeCompare(b, "es", { numeric: true })).map((code) => [
      code, `${code} · ${code.endsWith("-H") ? "Hombres" : "Mujeres"}`,
    ]);
    options("station-code", [["", entries.length ? "Selecciona la junta" : "Sin juntas registradas"], ...entries]);
    setSelectValue($("station-code"), codes.includes(current) ? current : "");
    $("station-code").disabled = saving || !entries.length;
    if (!dirty && !saving) loadEntry();
  }, () => {
    if (stationAlias !== place.alias) return;
    options("station-code", [["", "No se pudieron cargar las juntas"]]);
    $("station-code").disabled = true;
  });
}

function stationRange(first, last, sex) {
  if (!Number.isInteger(first) || !Number.isInteger(last) || first < 1 || last > 99999
    || last < first || last - first >= 450 || !["H", "M"].includes(sex)) return [];
  return Array.from({ length: last - first + 1 }, (_, index) =>
    `${String(first + index).padStart(3, "0")}-${sex}`);
}

function setupPollingPlaces() {
  const form = $("add-place");
  $("place-filter").oninput = renderPlaceTable;
  $("cancel-place-edit").onclick = () => {
    setPlaceEdit();
    $("place-feedback").textContent = "";
  };
  $("polling-place").required = true;
  onSelect($("polling-place"), () => {
    syncPlaceSelection();
    loadEntry();
  });
  $("add-stations").onsubmit = async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const alias = $("range-place").value;
    const first = form.elements.first.valueAsNumber;
    const last = form.elements.last.value === "" ? first : form.elements.last.valueAsNumber;
    const codes = stationRange(first, last, form.elements.sex.value);
    if (!codes.length) {
      $("range-feedback").textContent = "Verifica el rango. Puedes registrar hasta 450 juntas por operación.";
      return;
    }
    $("save-range").disabled = true;
    try {
      await store.addStations(alias, codes);
      $("range-feedback").textContent = `Juntas disponibles para captura: ${codes[0]} a ${codes.at(-1)}.`;
      form.elements.first.value = "";
      form.elements.last.value = "";
    } catch {
      $("range-feedback").textContent = "No se pudieron registrar las juntas.";
    } finally {
      $("save-range").disabled = false;
    }
  };
  form.onsubmit = async (event) => {
    event.preventDefault();
    const name = form.elements.name.value.trim();
    const alias = form.elements.alias.value.trim().toUpperCase();
    if (!name) {
      $("place-feedback").textContent = "Escribe el nombre del recinto.";
      return;
    }
    const editing = form.elements.alias.readOnly;
    const button = $("save-place");
    button.disabled = true;
    try {
      if (editing) await store.renamePollingPlace(alias, name);
      else await store.addPollingPlace(alias, name);
      $("place-feedback").textContent = editing ? "Nombre del recinto actualizado." : "Recinto registrado.";
      setPlaceEdit();
    } catch (error) {
      $("place-feedback").textContent = error.name === "DuplicateAlias" ? error.message : "No se pudo guardar el recinto.";
    } finally {
      button.disabled = false;
    }
  };
}

function setPlaceEdit(place) {
  const form = $("add-place");
  form.elements.name.value = place?.name ?? "";
  form.elements.alias.value = place?.alias ?? "";
  form.elements.alias.readOnly = Boolean(place);
  $("save-place").textContent = place ? "Guardar cambios" : "Registrar recinto";
  $("cancel-place-edit").hidden = !place;
}

function actionButton(icon, label, context) {
  const button = element("button", "", "secondary table-action");
  button.type = "button";
  button.setAttribute("aria-label", `${label} · ${context}`);
  const symbol = element("span", icon, "action-icon");
  symbol.setAttribute("aria-hidden", "true");
  button.append(symbol, element("span", label));
  return button;
}

function renderPlaceTable() {
  const normalize = (value) => value.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
  const query = normalize($("place-filter").value.trim());
  const filtered = pollingPlaces.filter((place) => normalize(placeOption(place)).includes(query));
  $("place-count").textContent = `${filtered.length} de ${pollingPlaces.length} recintos`;
  $("place-list").replaceChildren(...filtered.map((place) => {
    const row = element("tr", "");
    const actions = element("td", "");
    const group = element("div", "", "actions table-actions");
    const edit = actionButton("✎", "Editar", place.name);
    edit.onclick = () => {
      if ($("save-place").disabled) return;
      setPlaceEdit(place);
      $("place-feedback").textContent = "Puedes corregir el nombre. El alias identifica las juntas y actas.";
      $("add-place").elements.name.focus();
    };
    const view = actionButton("▦", "Ver juntas", place.name);
    view.onclick = () => openPlaceStations(place);
    group.append(edit, view);
    actions.append(group);
    row.append(element("td", place.name), element("td", place.alias), actions);
    return row;
  }));
}

function openPlaceStations(place) {
  const dialog = $("place-stations");
  const form = $("edit-station");
  const status = $("station-edit-status");
  const sexFilter = $("place-stations-sex");
  const table = $("place-stations-table");
  let editing;
  let stations;
  let loadError = false;
  $("place-stations-title").textContent = place.name;
  setSelectValue(sexFilter, "");
  form.hidden = true;
  status.textContent = "";
  dialog.showModal();
  function renderStations() {
    const sex = sexFilter.value;
    const codes = sex && stations ? stations.filter((code) => code.endsWith(`-${sex}`)) : [];
    table.hidden = codes.length === 0;
    $("place-stations-status").textContent = !sex ? "" : loadError ? "No se pudieron cargar las juntas."
      : !stations ? "Cargando juntas…" : codes.length ? `${codes.length} juntas registradas` : "No hay juntas para esta selección.";
    $("place-stations-list").replaceChildren(...codes.sort((a, b) => a.localeCompare(b, "es", { numeric: true })).map((code) => {
      const [number, sex] = code.split("-");
      const row = element("tr", "");
      const actions = element("td", "");
      const edit = actionButton("✎", "Editar", code);
      edit.onclick = () => {
        if (form.querySelector("button").disabled) return;
        editing = code;
        form.hidden = false;
        form.elements.number.value = Number(number);
        setSelectValue(form.elements.sex, sex);
        status.textContent = `Editando ${code}`;
        form.elements.number.focus();
      };
      actions.append(edit);
      row.append(element("td", code), element("td", sex === "M" ? "Mujeres" : "Hombres"), actions);
      return row;
    }));
  }
  onSelect(sexFilter, () => {
    form.hidden = true;
    status.textContent = "";
    renderStations();
  });
  renderStations();
  const stop = store.watchStations(place.alias, (codes) => {
    stations = codes;
    renderStations();
  }, () => {
    loadError = true;
    renderStations();
  });
  dialog.onclose = stop;
  $("cancel-station-edit").onclick = () => { form.hidden = true; status.textContent = ""; };
  form.onsubmit = async (event) => {
    event.preventDefault();
    const number = form.elements.number.valueAsNumber;
    const [next] = stationRange(number, number, form.elements.sex.value);
    if (!next || !editing) return;
    const button = form.querySelector("button");
    button.disabled = true;
    try {
      await store.editStation(place.alias, editing, next);
      form.hidden = true;
      status.textContent = `Junta guardada como ${next}.`;
    } catch (error) {
      status.textContent = error.code ? "No se pudo guardar la junta." : error.message;
    } finally {
      button.disabled = false;
    }
  };
}

function orderedPollingPlaces(places) {
  const preferred = [
    /\b11 (?:de )?octubre\b/,
    /\babdon calderon\b/,
    /\bricaurte\b/,
    /\bgarcia moreno\b/,
    /\bpijullo\b/,
    /\bsalampe\b/,
    /\bla hojita\b/,
    /\bpotosi\b/,
    /\bla industria\b/,
  ];
  const rank = ({ name, alias }) => {
    const normalize = (value) => value.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "")
      .replace(/[^a-z0-9]+/g, " ").trim();
    const normalizedName = normalize(name);
    const nameIndex = preferred.findIndex((pattern) => pattern.test(normalizedName));
    if (nameIndex >= 0) return nameIndex;
    const normalizedAlias = normalize(alias);
    const aliasIndex = preferred.findIndex((pattern) => pattern.test(normalizedAlias));
    return aliasIndex < 0 ? preferred.length : aliasIndex;
  };
  return [...places].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, "es"));
}

function renderPollingPlaces(places) {
  const selectedAlias = selectedPlace()?.alias;
  pollingPlaces = orderedPollingPlaces(places);
  const selected = pollingPlaces.find(({ alias }) => alias === selectedAlias);
  options("polling-place", [["", "Selecciona el recinto"], ...pollingPlaces.map((place) => [place.alias, placeOption(place)])]);
  if (selected) setSelectValue($("polling-place"), selected.alias);
  renderPlaceTable();
  const previous = $("range-place").value;
  options("range-place", [["", "Selecciona el recinto"], ...pollingPlaces.map((place) => [place.alias, placeOption(place)])]);
  if (pollingPlaces.some(({ alias }) => alias === previous)) setSelectValue($("range-place"), previous);
  $("polling-place-status").textContent = places.length ? "" : "Aún no hay recintos registrados.";
  syncPlaceSelection();
  if (!dirty) loadEntry();
}

function loadEntry() {
  const contest = contestFor("capture-scope");
  const record = currentRecord();
  loadedRevision = record?.revision ?? 0;
  dirty = false;
  $("reload-entry").hidden = true;
  $("record-state").textContent = record ? `Acta publicada · revisión ${loadedRevision}`
    : stationCode() ? "Acta pendiente" : demo || selectedPlace()
      ? "Selecciona la junta." : "Selecciona el recinto electoral.";
  $("publish").textContent = record ? "Publicar corrección" : "Publicar acta";
  $("counts").replaceChildren(...countsFor(contest).map(([id, name]) => {
    const label = element("label", name);
    const input = document.createElement("input");
    Object.assign(input, {
      type: "number", min: "0", max: "1000000", step: "1", required: true,
      name: id, inputMode: "numeric", value: record?.votes[id] ?? "",
    });
    label.append(input);
    return label;
  }));
  updateTotal();
}

function updateTotal() {
  const sum = [...$("counts").querySelectorAll("input")].reduce((total, input) => total + (input.valueAsNumber || 0), 0);
  $("entry-total").textContent = `Total de votos del acta: ${number.format(sum)}`;
}

let captureManager = false;
let capturePanel = "entry";

function updateAccess() {
  const tablist = $("capture-tabs");
  const canManage = allowed && captureManager;
  if (!canManage) capturePanel = "entry";
  tablist.hidden = !allowed;
  for (const tab of tablist.querySelectorAll('[role="tab"]')) {
    const panel = tab.getAttribute("aria-controls");
    const isEntry = panel === "entry";
    const selected = panel === capturePanel;
    tab.hidden = !isEntry && !canManage;
    tab.tabIndex = selected ? 0 : -1;
    tab.setAttribute("aria-selected", String(selected));
    $(panel).hidden = !allowed || !selected || (isEntry && !ready);
  }
}

function setupCaptureTabs() {
  const tablist = $("capture-tabs");
  function activate(tab) {
    if (!tab || tab.hidden || tablist.hidden) return;
    capturePanel = tab.getAttribute("aria-controls");
    updateAccess();
    tab.focus();
  }
  tablist.onclick = (event) => activate(event.target.closest('[role="tab"]'));
  tablist.onkeydown = (event) => {
    const tabs = [...tablist.querySelectorAll('[role="tab"]:not([hidden])')];
    const current = tabs.indexOf(event.target);
    if (current === -1) return;
    let next;
    switch (event.key) {
      case "ArrowRight": next = (current + 1) % tabs.length; break;
      case "ArrowLeft": next = (current + tabs.length - 1) % tabs.length; break;
      case "Home": next = 0; break;
      case "End": next = tabs.length - 1; break;
      default: return;
    }
    event.preventDefault();
    activate(tabs[next]);
  };
}

function feedback(message) {
  $("feedback").textContent = message;
}

function setupOperatorManager() {
  const form = $("invite-operator");
  const message = $("operator-feedback");
  async function setPermission(email, enabled) {
    try {
      await store.setOperator(email, enabled);
      message.textContent = enabled
        ? "Correo autorizado. La persona ya puede crear su cuenta en Captura."
        : "Se retiró el permiso para registrar actas.";
      await renderOperators();
    } catch {
      message.textContent = "No se pudo actualizar el acceso.";
    }
  }
  async function renderOperators() {
    try {
      const operators = await store.listOperators();
      $("operator-list").replaceChildren(...operators.map(([email, enabled]) => {
        const row = element("li", "");
        const button = element("button", enabled ? "Revocar acceso" : "Volver a autorizar", "secondary");
        button.type = "button";
        button.setAttribute("aria-label", `${button.textContent} de ${email}`);
        button.onclick = async () => {
          button.disabled = true;
          await setPermission(email, !enabled);
          button.disabled = false;
        };
        row.append(element("span", `${email} · ${enabled ? "Autorizado" : "Revocado"}`), button);
        return row;
      }));
    } catch {
      message.textContent = "No se pudo cargar la lista de operadores.";
    }
  }
  form.onsubmit = async (event) => {
    event.preventDefault();
    const email = form.elements.email.value.trim().toLowerCase();
    if (email.includes("/")) {
      message.textContent = "El correo contiene un carácter incompatible.";
      return;
    }
    const button = form.querySelector("button");
    button.disabled = true;
    await setPermission(email, true);
    button.disabled = false;
  };
  return renderOperators;
}

function setSaving(value) {
  saving = value;
  for (const control of $("entry").querySelectorAll("select, input, button")) control.disabled = value;
  if (!demo && $("station-code").options.length <= 1) $("station-code").disabled = true;
  $("logout").disabled = value;
}

async function publish(event) {
  event.preventDefault();
  if (saving || !allowed || !ready || !stationCode()) return;
  const id = recordId(contestFor("capture-scope"), stationCode());
  const votes = Object.fromEntries([...$("counts").querySelectorAll("input")].map((input) => [input.name, input.valueAsNumber]));
  const station = demo ? $("station").selectedOptions[0].textContent : stationCode().toUpperCase();
  if (!confirm(`¿${$("publish").textContent} para ${station}?`)) return;
  setSaving(true);
  feedback("Publicando…");
  try {
    await store.save(id, votes, loadedRevision, selectedPlace()?.alias, $("station-code").value);
    dirty = false;
    if (currentRecord()?.revision !== loadedRevision) loadEntry();
    feedback("Acta publicada correctamente.");
  } catch (error) {
    if (error.name === "RevisionConflict") $("reload-entry").hidden = false;
    feedback(error.code ? "No se pudo publicar. Revisa la conexión y los permisos." : error.message);
  } finally {
    setSaving(false);
  }
}

function setupCapture() {
  setupCaptureTabs();
  $("demo-station").hidden = !demo;
  $("entry-polling-place").hidden = demo;
  $("live-station").hidden = demo;
  $("station-code").required = !demo;
  onSelect($("station-code"), loadEntry);
  options("capture-office", offices.map((name) => [name, name]));
  fillScopes("capture-scope", offices[0]);
  fillStations();
  onSelect($("capture-office"), () => {
    fillScopes("capture-scope", $("capture-office").value);
    fillStations();
  });
  onSelect($("capture-scope"), fillStations);
  onSelect($("station"), loadEntry);
  $("reload-entry").onclick = () => {
    if (!dirty || confirm("¿Descartar los cambios sin publicar y cargar la versión más reciente?")) {
      loadEntry();
      feedback("");
    }
  };
  $("counts").oninput = () => {
    dirty = true;
    updateTotal();
  };
  $("entry").onsubmit = publish;
  if (demo) return;
  $("capture-settings").onsubmit = async (event) => {
    event.preventDefault();
    if (!settingsReady) return;
    const button = $("save-settings");
    const select = $("prefecture-enabled");
    const enabled = select.value === "yes";
    button.disabled = true;
    select.disabled = true;
    try {
      await store.setPrefectureEnabled(enabled);
      $("settings-feedback").textContent = enabled ? "Prefectura habilitada." : "Prefectura oculta en Captura y en el tablero.";
    } catch {
      setSelectValue(select, prefectureEnabled ? "yes" : "no");
      $("settings-feedback").textContent = "No se pudo guardar la configuración.";
    } finally {
      button.disabled = false;
      select.disabled = false;
    }
  };
  setupPollingPlaces();
  let stopPollingPlaces;
  const renderOperators = setupOperatorManager();
  function showAccess(user, permissions) {
    allowed = permissions.allowed;
    captureManager = permissions.manager;
    if (ready) loadEntry();
    updateAccess();
    $("login").hidden = Boolean(user);
    $("logout").hidden = !user;
    $("verify-operator").hidden = !permissions.needsVerification;
    if (!permissions.manager) setPlaceEdit();
    if (allowed && !stopPollingPlaces) {
      stopPollingPlaces = store.watchPollingPlaces(renderPollingPlaces, () => {
        renderPollingPlaces([]);
        $("polling-place-status").textContent = "No se pudo cargar el listado de recintos.";
      });
    } else if (!allowed && stopPollingPlaces) {
      stopPollingPlaces();
      stopPollingPlaces = undefined;
      setSelectValue($("polling-place"), "");
      setSelectValue($("station-code"), "");
      renderPollingPlaces([]);
    }
    if (permissions.manager) renderOperators();
    else $("operator-list").replaceChildren();
    feedback(user && !allowed && !permissions.needsVerification
      ? "Esta cuenta no está habilitada para publicar actas." : "");
  }
  store.watchUser(showAccess, () => {
    allowed = false;
    updateAccess();
    feedback("No se pudieron verificar los permisos del operador.");
  });
  $("register-operator").onclick = async () => {
    const form = $("login");
    if (!form.reportValidity()) return;
    const { email, password } = Object.fromEntries(new FormData(form));
    if (password.length < 6) {
      feedback("Elige una contraseña de al menos seis caracteres.");
      return;
    }
    $("register-operator").disabled = true;
    try {
      await store.register(email.trim().toLowerCase(), password);
      form.reset();
    } catch {
      feedback("No se pudo completar el registro. Si ya tienes cuenta, prueba a ingresar o restablecer la contraseña.");
    } finally {
      $("register-operator").disabled = false;
    }
  };
  $("resend-verification").onclick = async () => {
    try {
      await store.resendVerification();
      feedback("Enlace de verificación enviado.");
    } catch {
      feedback("No se pudo reenviar el enlace. Intenta nuevamente en unos minutos.");
    }
  };
  $("check-verification").onclick = async () => {
    try {
      const permissions = await store.refreshAccess();
      showAccess(true, permissions);
      if (permissions.needsVerification) feedback("Firebase todavía no confirma la verificación del correo.");
    } catch {
      feedback("No se pudo comprobar la verificación del correo.");
    }
  };
  $("login").onsubmit = async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector("button");
    const { email, password } = Object.fromEntries(new FormData(form));
    button.disabled = true;
    feedback("Ingresando…");
    try {
      await store.login(email, password);
      form.reset();
    } catch {
      feedback("No se pudo ingresar. Verifica el correo, la contraseña y la conexión.");
    } finally {
      button.disabled = false;
    }
  };
  $("reset-password").onclick = async () => {
    const email = $("login").elements.email;
    if (!email.reportValidity()) return;
    try {
      await store.resetPassword(email.value);
      feedback("Si la cuenta está habilitada, recibirás un enlace para restablecer tu contraseña.");
    } catch {
      feedback("No se pudo solicitar el enlace. Inténtalo de nuevo.");
    }
  };
  $("logout").onclick = async () => {
    try {
      await store.logout();
    } catch {
      feedback("No se pudo cerrar la sesión.");
    }
  };
}

async function start() {
  setupSelect2();
  $("candidate-detail").onclose = () => {
    const detail = candidateDetail;
    candidateDetail = undefined;
    detail?.stopPlaces?.();
    for (const stop of detail?.subscriptions.values() ?? []) stop();
  };
  $("election").textContent = election.name;
  $(capture ? "capture-link" : "public-link").setAttribute("aria-current", "page");
  if (demo) {
    $("public-link").href = "?demo";
    $("capture-link").href = "?vista=captura&demo";
    $("notice").textContent = "Demostración con datos ficticios. Las actas se guardan en este navegador y se comparten entre sus pestañas.";
    $("notice").hidden = false;
  }
  if (capture) {
    $("title").textContent = "Captura de actas";
    $("subtitle").textContent = "Registra o corrige los votos de una mesa.";
    $("capture").hidden = false;
  }
  try {
    store = await openStore();
    if (capture) setupCapture();
    else {
      renderTabs();
      fillScopes("scope", office);
      onSelect($("scope"), renderDashboard);
    }
    if (!demo) store.watchSettings(applyCaptureSettings, () => {
      $("settings-feedback").textContent = "No se pudo cargar la configuración de Captura.";
    });
    store.listen((data, cached) => {
      records = data;
      ready = true;
      $("connection").textContent = demo ? "Modo demostración" : cached ? "Datos locales · esperando conexión" : "En vivo";
      if (capture) {
        if (!dirty && !saving) loadEntry();
        if (dirty && !saving && (currentRecord()?.revision ?? 0) !== loadedRevision) {
          $("reload-entry").hidden = false;
          feedback("El acta cambió en otra sesión. Carga la última versión antes de publicar.");
        }
        updateAccess();
      } else {
        $("dashboard").hidden = false;
        renderDashboard();
      }
    }, () => {
      ready = false;
      $("connection").textContent = "No se pudieron sincronizar los resultados. Recarga la página.";
      if (capture) updateAccess();
    });
  } catch (error) {
    $("connection").textContent = `No se pudo iniciar el sistema. ${error.message}`;
  }
}

start();

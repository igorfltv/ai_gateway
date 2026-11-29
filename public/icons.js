const shapes = {
  workspace: '<path d="M3 4h18v16H3zM3 9h18M8 9v11"/>',
  guide: '<path d="M3 4.5c3-.8 6-.5 9 1.5 3-2 6-2.3 9-1.5v14c-3-.8-6-.5-9 1.5-3-2-6-2.3-9-1.5zM12 6v14"/>',
  sliders: '<path d="M4 7h6m4 0h6M4 17h10m4 0h2"/><circle cx="12" cy="7" r="2"/><circle cx="16" cy="17" r="2"/>',
  device: '<path d="M3 4h18v13H3zM8 21h8m-4-4v4"/>',
  terminal: '<rect x="2.5" y="4" width="19" height="16" rx="2"/><path d="m6.5 9 3 3-3 3m6 0h4"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5m-18 4 9 5 9-5"/>',
  plug: '<path d="m9 8 7 7m-5-5 4-4m-1 7 4-4m-9-1-2 2a4 4 0 0 0 6 6l2-2m-9 3-3 3"/>',
  server: '<rect x="3" y="3" width="18" height="7" rx="2"/><rect x="3" y="14" width="18" height="7" rx="2"/><path d="M6.5 6.5h.5m-.5 11h.5m7-11h4m-4 11h4"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  copy: '<rect x="8" y="8" width="12" height="13" rx="2"/><path d="M15 8V4a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h4"/>',
  arrow: '<path d="M4 12h15m-6-6 6 6-6 6"/>',
  chevron: '<path d="m9 5 7 7-7 7"/>', down: '<path d="m6 9 6 6 6-6"/>',
  check: '<path d="m4.5 12 5 5 10-11"/>', plus: '<path d="M12 5v14M5 12h14"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4.5 4.5"/>',
  logout: '<path d="M10 4H4v16h6m-1-8h12m-4-4 4 4-4 4"/>',
  login: '<path d="M14 4h6v16h-6M3 12h12m-4-4 4 4-4 4"/>',
  box: '<path d="m12 2.5 8.5 5v9l-8.5 5-8.5-5v-9l8.5-5Zm-8.5 5 8.5 5 8.5-5M12 12.5v9M8 5l8 5"/>',
  shield: '<path d="M12 2.5c2.5 2 5.5 3 8 3.5v5.2c0 4.3-3 7.7-8 10.3-5-2.6-8-6-8-10.3V6c2.5-.5 5.5-1.5 8-3.5Z"/><path d="m8.5 11.8 2.2 2.2 4.8-5"/>',
  code: '<path d="m7 7-5 5 5 5m10-10 5 5-5 5m-3-14-4 18"/>',
}

export function icon(name) {
  return `<svg class="icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${shapes[name]}</svg>`
}

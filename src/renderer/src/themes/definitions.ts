import { WorkstationTheme } from './types';

export const STUDIO_THEME: WorkstationTheme = {
  id: 'cad',
  name: 'Charcoal OLED',
  tagline: 'Sound Library',
  type: 'cad',
  font: 'system-ui',
  desc: 'Pure black backgrounds, charcoal surfaces and neutral silver accents.',
  uiSize: '16px',
  uiRadius: '6px',
  className: 'style-cad',
  colors: {
    bgMain: '#000000',
    bgPanel: '#181818',
    bgPanelHeader: '#101010',
    bgInput: '#0a0a0a',
    accent: '#c4c4c4',
    accentText: '#0a0a0a',
    border: '#3c3c3c',
    textMain: '#ededed',
    textMuted: '#a8a8a8',
  },
};

export const WORKSTATION_THEMES: WorkstationTheme[] = [STUDIO_THEME];


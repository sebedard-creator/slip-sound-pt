import { WorkstationTheme } from './types';

export const STUDIO_THEME: WorkstationTheme = {
  id: 'cad',
  name: 'Slip Sound Studio',
  tagline: 'Sound Library',
  type: 'cad',
  font: 'Inter',
  desc: 'Steel gray surfaces with copper details.',
  uiSize: '12px',
  uiRadius: '6px',
  className: 'style-cad',
  colors: {
    bgMain: '#414a55',
    bgPanel: '#4a5562',
    bgPanelHeader: '#39434e',
    bgInput: '#333d48',
    accent: '#aac0d3',
    accentText: '#212a33',
    border: '#535f6c',
    textMain: '#eff4f8',
    textMuted: '#c1cbd5',
  },
};

export const WORKSTATION_THEMES: WorkstationTheme[] = [STUDIO_THEME];


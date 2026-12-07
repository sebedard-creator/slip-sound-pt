import { dialog, type BrowserWindow } from 'electron'

export async function confirmLibraryRemoval(
  window: BrowserWindow,
  folder: string
): Promise<'cancel' | 'hide' | 'delete'> {
  const result = await dialog.showMessageBox(window, {
    type: 'warning',
    title: 'Remove Local Library',
    message: 'Remove this local library from the list?',
    detail: `${folder}\n\nThe catalog is kept unless the checkbox is selected. Deleting the catalog permanently removes its indexed metadata, Popularity and saved similarity analysis. You can rebuild these indexes from the original audio files.`,
    checkboxLabel: 'Also permanently delete the catalog database',
    checkboxChecked: false,
    buttons: ['Cancel', 'Remove'],
    defaultId: 0,
    cancelId: 0,
    noLink: true
  })
  if (result.response !== 1) return 'cancel'
  return result.checkboxChecked ? 'delete' : 'hide'
}

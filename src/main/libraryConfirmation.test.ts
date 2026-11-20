import { beforeEach, expect, it, vi } from 'vitest'
import { dialog, type BrowserWindow } from 'electron'
import { confirmLibraryRemoval } from './libraryConfirmation'

vi.mock('electron', () => ({ dialog: { showMessageBox: vi.fn() } }))
beforeEach(() => vi.mocked(dialog.showMessageBox).mockReset())

it.each([
  { response: 0, checkboxChecked: false, choice: 'cancel' },
  { response: 0, checkboxChecked: true, choice: 'cancel' },
  { response: 1, checkboxChecked: false, choice: 'hide' },
  { response: 1, checkboxChecked: true, choice: 'delete' }
] as const)(
  'requires explicit confirmation before $choice',
  async ({ response, checkboxChecked, choice }) => {
    vi.mocked(dialog.showMessageBox).mockResolvedValue({ response, checkboxChecked })
    expect(await confirmLibraryRemoval({} as BrowserWindow, '/Media/My library')).toBe(choice)
    expect(dialog.showMessageBox).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        defaultId: 0,
        cancelId: 0,
        checkboxChecked: false,
        buttons: ['Cancel', 'Remove'],
        detail: expect.stringContaining('/Media/My library')
      })
    )
  }
)

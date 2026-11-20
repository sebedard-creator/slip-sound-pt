import { mkdir, realpath, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'

export async function getSessionAudioFolder(sessionPath: string): Promise<string> {
  if (typeof sessionPath !== 'string' || !isAbsolute(sessionPath) ||
      !(await stat(sessionPath).catch(() => null))?.isFile()) {
    throw new Error('Save the open Pro Tools session before sending media.')
  }
  const parent = dirname(await realpath(sessionPath))
  const folder = join(parent, 'Audio Files')
  try {
    await mkdir(folder)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
  if (!(await stat(folder)).isDirectory()) throw new Error('The session Audio Files path is not a folder.')
  return realpath(folder)
}

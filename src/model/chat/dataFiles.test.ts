import { describe, expect, it } from 'vitest'
import { dataFileExtension, fitsDataFileBytes, nextDataFileName } from './dataFiles'
import { fontHeader } from './testing'

describe('dataFileExtension', () => {
  it('takes the data and font endings in any case, and nothing else', () => {
    expect(['a.csv', 'b.TSV', 'c.Json', 'notes.txt', 'Inter.TTF', 'b.otf'].map(dataFileExtension)).toStrictEqual(['csv', 'tsv', 'json', 'txt', 'ttf', 'otf'])
    expect(['report.pdf', 'csv', 'data.csv.gz', 'table.xlsx', 'a.jsonl', 'a.ttc', 'b.woff2'].map(dataFileExtension)).toStrictEqual([null, null, null, null, null, null, null])
  })
})

describe('fitsDataFileBytes', () => {
  it('takes any bytes for a text ending', () => {
    expect(fitsDataFileBytes(new TextEncoder().encode('a,b\n1,2\n'), 'csv')).toBe(true)
    expect(fitsDataFileBytes(fontHeader('wOFF'), 'txt')).toBe(true)
  })

  it('takes either kind of font for either font ending, and nothing else', () => {
    expect(fitsDataFileBytes(fontHeader('OTTO'), 'ttf')).toBe(true)
    expect(fitsDataFileBytes(fontHeader([0, 1, 0, 0]), 'otf')).toBe(true)
    expect(fitsDataFileBytes(new TextEncoder().encode('no font'), 'ttf')).toBe(false)
    expect(fitsDataFileBytes(fontHeader('wOF2'), 'otf')).toBe(false)
  })
})

describe('nextDataFileName', () => {
  it('starts at 1 in an empty folder', () => {
    expect(nextDataFileName('csv', [], [])).toBe('data-1.csv')
  })

  it('goes past the highest number of the folder, of any ending and any case, so no file is replaced', () => {
    expect(nextDataFileName('json', ['data-1.csv', 'DATA-7.TXT', 'data-3.tsv', 'beats-a.json', 'data-x.csv', 'data-2'], [])).toBe('data-8.json')
  })

  // A file that a model deleted: the old path in the conversation must not
  // name the new file.
  it('goes past the highest number that a text of the conversation names', () => {
    expect(nextDataFileName('csv', ['data-1.csv'], ['Plot /work/data-1.csv', 'and /work/data-4.json too', 'data-9.csv is no path', '/apps/data-12.csv'])).toBe('data-5.csv')
  })
})

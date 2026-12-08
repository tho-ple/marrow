import { describe, expect, it } from 'vitest';
import { appName, argsFor } from './editor';

describe('open with', () => {
  it('names apps the way people know them', () => {
    expect(appName('C:\\Program Files\\JetBrains\\Rider 2026.2\\bin\\rider64.exe')).toBe('Rider');
    expect(appName('C:\\Users\\me\\AppData\\Local\\Programs\\Microsoft VS Code\\bin\\code.cmd')).toBe('Visual Studio Code');
    expect(appName('system')).toBe('Windows default app');
    expect(appName('D:\\tools\\myedit.exe')).toBe('myedit');
  });

  it('tells each editor the line its own way', () => {
    expect(argsFor('rider64.exe', 'a.ts', 12)).toEqual(['--line', '12', 'a.ts']);
    expect(argsFor('code.cmd', 'a.ts', 12)).toEqual(['-g', 'a.ts:12']);
    expect(argsFor('notepad++.exe', 'a.ts', 12)).toEqual(['-n12', 'a.ts']);
    expect(argsFor('subl.exe', 'a.ts', 12)).toEqual(['a.ts:12']);
    expect(argsFor('notepad.exe', 'a.ts', 12)).toEqual(['a.ts']);
    expect(argsFor('rider64.exe', 'a.ts', null)).toEqual(['a.ts']);
  });
});

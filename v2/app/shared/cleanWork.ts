export const workApps = new Map([
  ['soffice.bin', 'LibreOffice'], ['libreoffice', 'LibreOffice'], ['libreoffice-calc', 'LibreOffice Calc'],
  ['libreoffice-writer', 'LibreOffice Writer'], ['google-chrome', 'Chrome'], ['chromium', 'Chromium'],
  ['firefox', 'Firefox'], ['firefox.exe', 'Firefox'], ['org.mozilla.firefox', 'Firefox'],
  ['com.apple.safari', 'Safari'], ['thunderbird', 'Thunderbird'], ['com.apple.mail', 'Mail'],
  ['powerpnt.exe', 'PowerPoint'], ['com.microsoft.powerpoint', 'PowerPoint'],
  ['code.exe', 'VS Code'], ['com.microsoft.vscode', 'VS Code'], ['code', 'VS Code'],
  ['figma.exe', 'Figma'], ['com.figma.desktop', 'Figma'], ['figma', 'Figma'],
  ['excel.exe', 'Excel'], ['com.microsoft.excel', 'Excel'],
  ['outlook.exe', 'Outlook'], ['com.microsoft.outlook', 'Outlook'], ['olk.exe', 'Outlook'],
  ['msedge.exe', 'Edge'], ['com.microsoft.edgemac', 'Edge'],
  ['chrome.exe', 'Chrome'], ['com.google.chrome', 'Chrome'],
  ['ms-teams.exe', 'Teams'], ['com.microsoft.teams2', 'Teams'], ['teams.exe', 'Teams'],
  ['winword.exe', 'Word'], ['com.microsoft.word', 'Word'],
])

export const tasks = [
  [/\bbank (?:account )?reconciliation\b/i, 'Bank reconciliation', 'Worked on the bank reconciliation'],
  [/\b(?:code review|pull request)\b/i, 'Code review', 'Worked on a code review'],
  [/\b(?:wireframes?|page design)\b/i, 'Page design', 'Worked on the page design'],
  [/\b(?:budget review|budget forecast)\b/i, 'Budget review', 'Worked on the budget'],
  [/\bvat return\b/i, 'VAT return', 'Worked on the VAT return'],
  [/\bvat\b/i, 'VAT records', 'Worked on VAT records'],
  [/\baudit plan(?:ning)?\b/i, 'Audit planning', 'Worked on the audit plan'],
  [/\bannual accounts\b/i, 'Annual accounts', 'Worked on the annual accounts'],
  [/\bpayroll\b/i, 'Payroll', 'Worked on payroll'],
  [/\bsupplier payments?\b/i, 'Supplier payments', 'Worked on supplier payments'],
  [/\b(?:supplier )?ledger\b/i, 'Ledger entries', 'Worked on the ledger'],
  [/\b(?:workforce|staff) planning\b/i, 'Staff planning', 'Worked on the staffing plan'],
  [/\b(?:operations|delivery) schedule\b/i, 'Operations schedule', 'Worked on scheduling'],
  [/\binvoices?\b/i, 'Invoices', 'Worked on invoices'],
] as const

export const descriptions = new Map<string, string>([
  ...tasks.map(([, name, description]) => [name, description + '.'] as const),
  ['Client work', 'The task is unclear.'],
])

export const appNames = new Set(workApps.values())

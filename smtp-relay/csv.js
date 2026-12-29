export function parseCsv(input) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;

  for (let index = 0; index < input.length; index++) {
    const char = input[index];
    if (char === '"' && inQuotes && input[index + 1] === '"') {
      field += '"';
      index++;
    } else if (char === '"') {
      inQuotes = !inQuotes;
    } else if (char === "," && !inQuotes) {
      row.push(field);
      field = "";
    } else if ((char === "\n" || char === "\r") && !inQuotes) {
      row.push(field);
      if (row.some(Boolean)) rows.push(row);
      row = [];
      field = "";
      if (char === "\r" && input[index + 1] === "\n") index++;
    } else {
      field += char;
    }
  }

  if (inQuotes) throw new Error("Malformed CSV: unterminated quoted field");
  row.push(field);
  if (row.some(Boolean)) rows.push(row);
  return rows;
}

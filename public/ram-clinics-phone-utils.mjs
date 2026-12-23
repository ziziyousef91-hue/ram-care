export function normalizeEgyptPhone(value) {
  const arabicDigits = "٠١٢٣٤٥٦٧٨٩";
  const persianDigits = "۰۱۲۳۴۵۶۷۸۹";
  let text = String(value ?? "").trim();
  text = text.replace(/[٠-٩]/g, (digit) => String(arabicDigits.indexOf(digit)));
  text = text.replace(/[۰-۹]/g, (digit) => String(persianDigits.indexOf(digit)));
  let compact = text.replace(/[\s().-]/g, "");
  if (compact.startsWith("00")) compact = "+" + compact.slice(2);
  if (/^01[0125]\d{8}$/.test(compact)) return "+20" + compact.slice(1);
  if (/^201[0125]\d{8}$/.test(compact)) compact = "+" + compact;
  if (/^\+201[0125]\d{8}$/.test(compact)) return compact;
  throw new TypeError("يرجى إدخال رقم موبايل مصري صحيح، مثل 01012345678.");
}

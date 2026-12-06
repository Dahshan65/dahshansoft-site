const languageButton = document.getElementById("language");
const translated = [...document.querySelectorAll("[data-en]")].map((element) => ({
  element, arabic: element.textContent,
}));
const ariaLabels = [...document.querySelectorAll("[data-aria-en]")].map((element) => ({
  element, arabic: element.getAttribute("aria-label"),
}));
const titleArabic = document.title;
const contact = document.getElementById("contact");
const chatUrl = new URL(contact.href);
const initialMessage = chatUrl.searchParams.get("text");

function setLanguage(language) {
  const english = language === "en";
  document.documentElement.lang = english ? "en" : "ar";
  document.documentElement.dir = english ? "ltr" : "rtl";
  document.title = english ? "Zakerlee Schools | Competency testing and student reports" : titleArabic;
  for (const { element, arabic } of translated) element.textContent = english ? element.dataset.en : arabic;
  for (const { element, arabic } of ariaLabels) element.setAttribute("aria-label", english ? element.dataset.ariaEn : arabic);
  languageButton.textContent = english ? "عربي" : "EN";
  languageButton.lang = english ? "ar" : "en";
  languageButton.setAttribute("aria-label", english ? "العربية" : "English");
  chatUrl.searchParams.set("text", english
    ? "Hello, I would like to request access to Zakerlee Schools.\nSchool name:\nSchool administrator email:"
    : initialMessage);
  contact.href = chatUrl.toString();
}

let savedLanguage;
try {
  savedLanguage = localStorage.getItem("ds_lang");
} catch {
  savedLanguage = "ar";
}
setLanguage(savedLanguage);
languageButton.addEventListener("click", () => {
  const next = document.documentElement.lang === "en" ? "ar" : "en";
  setLanguage(next);
  try { localStorage.setItem("ds_lang", next); } catch {}
});

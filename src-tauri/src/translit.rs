const CYR_TO_LAT: &[(char, &str)] = &[
    ('а', "a"), ('б', "b"), ('в', "v"), ('г', "g"), ('д', "d"),
    ('е', "e"), ('ё', "e"), ('ж', "zh"), ('з', "z"), ('и', "i"),
    ('й', "y"), ('к', "k"), ('л', "l"), ('м', "m"), ('н', "n"),
    ('о', "o"), ('п', "p"), ('р', "r"), ('с', "s"), ('т', "t"),
    ('у', "u"), ('ф', "f"), ('х', "kh"), ('ц', "ts"), ('ч', "ch"),
    ('ш', "sh"), ('щ', "sch"), ('ъ', ""), ('ы', "y"), ('ь', ""),
    ('э', "e"), ('ю', "yu"), ('я', "ya"),
];

const LAT_TO_CYR: &[(char, &str)] = &[
    ('a', "а"), ('b', "б"), ('c', "к"), ('d', "д"), ('e', "е"),
    ('f', "ф"), ('g', "г"), ('h', "х"), ('i', "и"), ('j', "й"),
    ('k', "к"), ('l', "л"), ('m', "м"), ('n', "н"), ('o', "о"),
    ('p', "п"), ('q', "к"), ('r', "р"), ('s', "с"), ('t', "т"),
    ('u', "у"), ('v', "в"), ('w', "в"), ('x', "кс"), ('y', "ы"),
    ('z', "з"),
];

const LAT_DIGRAPHS: &[(&str, &str)] = &[
    ("shch", "щ"), ("sch", "щ"), ("zh", "ж"), ("kh", "х"), ("ts", "ц"),
    ("ch", "ч"), ("sh", "ш"), ("yu", "ю"), ("ya", "я"), ("yo", "ё"),
    ("ye", "е"), ("iy", "ий"), ("ay", "ай"), ("oy", "ой"), ("ey", "ей"),
];

pub fn has_cyrillic(value: &str) -> bool {
    value.chars().any(|c| ('а'..='я').contains(&c) || ('А'..='Я').contains(&c) || c == 'ё' || c == 'Ё')
}

pub fn has_latin(value: &str) -> bool {
    value.chars().any(|c| c.is_ascii_alphabetic())
}

pub fn cyr_to_lat(value: &str) -> String {
    let mut out = String::with_capacity(value.len() * 2);
    for ch in value.chars() {
        let lower = ch.to_lowercase().next().unwrap_or(ch);
        match CYR_TO_LAT.iter().find(|(from, _)| *from == lower) {
            Some((_, mapped)) => {
                if ch.is_uppercase() {
                    out.push_str(&mapped.to_uppercase());
                } else {
                    out.push_str(mapped);
                }
            }
            None => out.push(ch),
        }
    }
    out
}

pub fn lat_to_cyr(value: &str) -> String {
    let lowered = value.to_lowercase();
    let mut out = String::with_capacity(lowered.len());
    let mut rest = lowered.as_str();

    while !rest.is_empty() {
        if let Some((from, to)) = LAT_DIGRAPHS.iter().find(|(from, _)| rest.starts_with(from)) {
            out.push_str(to);
            rest = &rest[from.len()..];
            continue;
        }

        let ch = rest.chars().next().unwrap();
        match LAT_TO_CYR.iter().find(|(from, _)| *from == ch) {
            Some((_, mapped)) => out.push_str(mapped),
            None => out.push(ch),
        }
        rest = &rest[ch.len_utf8()..];
    }

    out
}

/// Дополнительные варианты запроса для перекрёстного поиска по раскладкам.
pub fn query_variants(query: &str) -> Vec<String> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    let lowered = trimmed.to_lowercase();

    let mut variants = Vec::new();

    if has_cyrillic(&lowered) {
        let latin = cyr_to_lat(&lowered);
        if latin != lowered {
            variants.push(latin);
        }
    }

    if has_latin(&lowered) {
        let cyrillic = lat_to_cyr(&lowered);
        if cyrillic != lowered {
            variants.push(cyrillic);
        }
    }

    variants.retain(|variant| variant.trim().chars().count() >= 2);
    variants.dedup();
    variants
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn transliterates_cyrillic() {
        assert_eq!(cyr_to_lat("цой"), "tsoy");
        assert_eq!(cyr_to_lat("кино"), "kino");
        assert_eq!(cyr_to_lat("щука"), "schuka");
    }

    #[test]
    fn transliterates_latin() {
        assert_eq!(lat_to_cyr("kino"), "кино");
        assert_eq!(lat_to_cyr("shchuka"), "щука");
    }

    #[test]
    fn keeps_digits_and_spaces() {
        assert_eq!(cyr_to_lat("трек 5"), "trek 5");
        assert_eq!(lat_to_cyr("kino 5"), "кино 5");
    }

    #[test]
    fn variants_cover_both_scripts() {
        let variants = query_variants("Цой");
        assert!(variants.iter().any(|v| v == "tsoy"), "{:?}", variants);
        assert!(variants.iter().all(|v| v != "Цой"), "{:?}", variants);

        let variants = query_variants("kino");
        assert!(variants.iter().any(|v| v == "кино"), "{:?}", variants);
    }

    #[test]
    fn variants_empty_for_blank_or_short() {
        assert!(query_variants("").is_empty());
        assert!(query_variants("   ").is_empty());
        assert!(query_variants("a").is_empty());
    }

    #[test]
    fn variants_do_not_duplicate_input() {
        let variants = query_variants("kino");
        assert!(!variants.iter().any(|v| v == "kino"), "{:?}", variants);
    }
}

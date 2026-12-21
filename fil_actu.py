#!/usr/bin/env python3
"""Fil actu — agrège des flux RSS/Atom dans une interface uniforme, sans pub.

    python3 fil_actu.py            lance le serveur (accessible depuis le téléphone en wifi)
    python3 fil_actu.py collecter  met à jour public/ une fois, sans serveur

Un compte = un dossier comptes/<nom>/ avec son flux.json. La collecte produit
public/donnees/<nom>/articles.json pour chacun ; les contenus complets (public/contenu/)
sont communs. En ligne, une fonction Cloudflare ne sert à chaque personne que ses articles.
En local, le serveur montre le compte COMPTE=<nom> (par défaut le premier).

Aucune dépendance : bibliothèque standard Python 3.9+.
"""
import argparse
import email.utils
import hashlib
import html
import json
import os
import re
import shutil
import socket
import sys
import threading
import unicodedata
import time
import urllib.request
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from functools import partial
from html.parser import HTMLParser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qsl, urlencode, urljoin, urlparse, urlunparse

ICI = os.path.dirname(os.path.abspath(__file__))
PUBLIC = os.path.join(ICI, "public")
COMPTES = os.path.join(ICI, "comptes")
NOM_COMPTE = re.compile(r"^[a-z0-9][a-z0-9-]{0,30}$")
UA = "Mozilla/5.0 (compatible; fil-actu/1.0; lecteur RSS personnel)"


# ---------------------------------------------------------------- lecture XML

def local(tag):
    return tag.rsplit("}", 1)[-1] if isinstance(tag, str) else ""


def enfants(el):
    d = {}
    for c in el:
        d.setdefault(local(c.tag), []).append(c)
    return d


def texte(d, *noms):
    for n in noms:
        for c in d.get(n, []):
            t = "".join(c.itertext()).strip()
            if t:
                return t
    return ""


def lire_date(s):
    if not s:
        return None
    s = s.strip()
    try:
        dt = email.utils.parsedate_to_datetime(s)
    except (TypeError, ValueError, IndexError):
        try:
            dt = datetime.fromisoformat(re.sub(r"\.\d+", "", s).replace("Z", "+00:00"))
        except ValueError:
            return None
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def lien_atom(d):
    meilleur = ""
    for l in d.get("link", []):
        href = l.get("href")
        if not href:
            if (l.text or "").strip():
                return l.text.strip()          # RSS : <link>texte</link>
            continue
        if l.get("rel", "alternate") == "alternate":
            return href
        meilleur = meilleur or href
    return meilleur


EXT_IMAGE = re.compile(r"\.(jpe?g|png|webp|gif|avif)(\?|$)", re.I)


def trouver_image(d, contenu):
    candidats = []
    for g in d.get("group", []):                       # media:group
        candidats += list(g)
    for n in ("thumbnail", "content"):
        candidats += d.get(n, [])
    for c in candidats:
        u = c.get("url")
        if u and c.get("medium", "image") == "image" and not re.search(r"\.(mp4|mp3|m3u8)", u):
            return u
    for c in d.get("enclosure", []) + [l for l in d.get("link", []) if l.get("rel") == "enclosure"]:
        u = c.get("url") or c.get("href")
        if u and ((c.get("type") or "").startswith("image") or EXT_IMAGE.search(u)):
            return u
    m = re.search(r"<img[^>]+src=[\"']([^\"']+)", contenu or "")
    if m and not PIXEL.search(m.group(1)):
        return html.unescape(m.group(1))
    return ""


# ------------------------------------------------------------ texte et HTML

PIED = re.compile(
    r"(The post .{0,200} appeared first on .*|L[’']article .{0,200} est apparu en premier sur .*"
    r"|Cet article .{0,200} est apparu en premier sur .*)$", re.I)
SUITE = re.compile(r"\s*(\[…\]|\[\.\.\.\]|\[&hellip;\]|(Lire|Voir) la suite.*|Read more.*|Continue reading.*)$", re.I)


def en_texte(h):
    h = re.sub(r"(?is)<(script|style|figcaption|noscript)[^>]*>.*?</\1>", " ", h or "")
    t = html.unescape(re.sub(r"<[^>]+>", " ", h))
    t = re.sub(r"<[^>]+>", " ", t)                     # certains flux échappent deux fois
    t = re.sub(r"\s+", " ", t).strip()
    t = PIED.sub("", t)
    t = SUITE.sub("…", t)
    return t.strip()


def couper(t, n=320):
    if len(t) <= n:
        return t
    return t[:n].rsplit(" ", 1)[0].rstrip(",;:—-") + "…"


A_GARDER = {"p": "p", "br": "br", "h1": "h2", "h2": "h2", "h3": "h3", "h4": "h4", "h5": "h4", "h6": "h4",
            "ul": "ul", "ol": "ol", "li": "li", "blockquote": "blockquote", "strong": "strong", "b": "strong",
            "em": "em", "i": "em", "a": "a", "figure": "figure", "figcaption": "figcaption",
            "pre": "pre", "code": "code", "hr": "hr", "table": "table", "tr": "tr", "td": "td", "th": "th",
            "thead": "thead", "tbody": "tbody"}
A_JETER = {"script", "style", "iframe", "noscript", "form", "button", "svg", "video", "audio", "object",
           "embed", "aside", "nav", "footer", "header", "select", "input", "textarea", "canvas", "template"}
VIDES = {"img", "br", "hr", "input", "meta", "link", "source", "wbr", "col", "area", "embed", "param", "track"}
EST_PUB = re.compile(r"(^|[\s_-])(ad|ads|advert\w*|pub|publicite|sponsor\w*|promo\w*|newsletter|related|"
                     r"share|sharing|social|outbrain|taboola|affiliat\w*|banner)($|[\s_-])", re.I)
PIXEL = re.compile(r"feeds\.feedburner|feedsportal|doubleclick|pixel|stats\.wp\.com|/tracking|"
                   r"/beacon|googleadservices|analytics", re.I)


class Nettoyeur(HTMLParser):
    """Ne laisse passer qu'une liste blanche de balises, sans attributs sauf liens et images."""

    def __init__(self, base):
        super().__init__(convert_charrefs=True)
        self.base, self.out, self.pile, self.saut = base, [], [], 0

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag in VIDES:
            if self.saut:
                return
            if tag in ("br", "hr"):
                self.out.append("<%s>" % tag)
            elif tag == "img":
                self.image(a)
            return
        if self.saut:
            self.pile.append((tag, None, False))
            return
        if tag in A_JETER or EST_PUB.search("%s %s" % (a.get("class") or "", a.get("id") or "")):
            self.saut += 1
            self.pile.append((tag, None, True))
            return
        sortie = A_GARDER.get(tag)
        if sortie == "a":
            href = urljoin(self.base, a.get("href") or "")
            if urlparse(href).scheme in ("http", "https"):
                self.out.append('<a href="%s" target="_blank" rel="noopener noreferrer nofollow">'
                                % html.escape(href))
            else:
                sortie = None
        elif sortie:
            self.out.append("<%s>" % sortie)
        self.pile.append((tag, sortie, False))

    def handle_endtag(self, tag):
        if tag in VIDES or not any(t == tag for t, _, _ in self.pile):
            return
        while self.pile:
            t, sortie, debut = self.pile.pop()
            if sortie:
                self.out.append("</%s>" % sortie)
            if debut:
                self.saut -= 1
            if t == tag:
                break

    def handle_data(self, data):
        if not self.saut:
            self.out.append(html.escape(data, quote=False))

    def image(self, a):
        src = a.get("src") or a.get("data-src") or a.get("data-lazy-src") or ""
        src = urljoin(self.base, src)
        if urlparse(src).scheme not in ("http", "https") or PIXEL.search(src):
            return
        for dim in ("width", "height"):
            if (a.get(dim) or "").strip() in ("0", "1", "2"):
                return
        self.out.append('<img src="%s" alt="%s" loading="lazy" referrerpolicy="no-referrer">'
                        % (html.escape(src), html.escape(a.get("alt") or "")))

    def resultat(self):
        while self.pile:
            t, sortie, _ = self.pile.pop()
            if sortie:
                self.out.append("</%s>" % sortie)
        h = "".join(self.out)
        h = re.sub(r"<(p|li|h\d|blockquote|figure)>\s*(<br>\s*)*</\1>", "", h)
        return h.strip()


def nettoyer_html(h, base):
    n = Nettoyeur(base)
    try:
        n.feed(h or "")
        n.close()
    except Exception:
        return ""
    return n.resultat()


# ------------------------------------------------------------------ collecte

def telecharger(url):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/rss+xml, application/atom+xml, application/xml, text/xml, */*"})
    with urllib.request.urlopen(req, timeout=20) as r:
        return r.read()


SUIVI = re.compile(r"^(utm_|at_|xtor$|fbclid$|gclid$|mc_)", re.I)


def sans_suivi(lien):
    """Retire les paramètres de suivi (at_campaign, utm_source, #xtor=…) : certains changent
    à chaque collecte, ce qui changeait l'identifiant de l'article et faisait oublier qu'il était lu."""
    p = urlparse(lien)
    garder = [(k, v) for k, v in parse_qsl(p.query, keep_blank_values=True) if not SUIVI.match(k)]
    return urlunparse(p._replace(query=urlencode(garder), fragment=""))


ESPERLUETTE_NUE = re.compile(rb"&(?!(?:[A-Za-z][A-Za-z0-9]*|#[0-9]+|#x[0-9A-Fa-f]+);)")
CONTROLE = re.compile(rb"[\x00-\x08\x0b\x0c\x0e-\x1f]")


def analyser_xml(brut):
    """Lit le flux ; s'il est mal formé, répare les fautes courantes et réessaie :
    un « & » nu dans une adresse (L'Équipe : ?gameday=3&box=95), des caractères de contrôle."""
    try:
        return ET.fromstring(brut)
    except ET.ParseError:
        return ET.fromstring(CONTROLE.sub(b"", ESPERLUETTE_NUE.sub(b"&amp;", brut)))


def lire_flux(brut, source, regles, limite_date, maxi):
    racine = analyser_xml(brut)
    elements = [e for e in racine.iter() if local(e.tag) in ("item", "entry")]
    articles, ecartes = [], 0
    for el in elements:
        d = enfants(el)
        titre = en_texte(texte(d, "title"))
        lien = lien_atom(d) or texte(d, "guid", "id")
        if not titre or not lien.startswith("http"):
            continue
        categories = [("".join(c.itertext()) or c.get("term") or "").strip() for c in d.get("category", [])]
        if est_pub(regles, titre, categories, lien):
            ecartes += 1
            continue
        lien = sans_suivi(lien)                            # identifiant stable d'une collecte à l'autre
        if source.get("ignorer_titre") and re.search(source["ignorer_titre"], titre, re.I):
            continue                                       # rubrique de service propre à une source
        if source.get("sans_cyclisme") and regles["cyclisme"] and any(
                regles["cyclisme"].search(t) for t in [titre, urlparse(lien).path] + categories):
            continue                                       # le vélo a son propre onglet
        date = lire_date(texte(d, "pubDate", "published", "updated", "date", "issued"))
        if date and date < limite_date:
            continue
        resume_brut = texte(d, "description", "summary")
        complet_brut = texte(d, "encoded", "content", "body") or resume_brut
        resume = couper(en_texte(resume_brut) or en_texte(complet_brut))
        contenu = nettoyer_html(complet_brut, lien)
        complet = len(en_texte(contenu)) > max(900, len(resume) + 300)
        articles.append({
            "id": hashlib.sha1(lien.encode()).hexdigest()[:12],
            "titre": titre,
            "lien": lien,
            "source": source["nom"],
            "section": source["section"],
            "date": (date or datetime.now(timezone.utc)).isoformat(timespec="seconds"),
            "resume": resume,
            "image": trouver_image(d, complet_brut + resume_brut),
            "sections": ranger(regles, source, categories, lien),
            "lieux": localiser(regles, source, titre, resume, categories, lien),
            "complet": complet,
            "_contenu": contenu if complet else "",
        })
    articles.sort(key=lambda a: a["date"], reverse=True)
    return articles[:maxi], ecartes


def compiler_regles(cfg):
    ex = cfg.get("exclure", {})
    regles = {k: [re.compile(p, re.I) for p in ex.get(k, [])] for k in ("titre", "categorie", "lien")}
    # rubriques : une catégorie attire aussi les articles des autres flux dont l'adresse
    # (lemonde.fr/sport/…) ou la catégorie RSS (« Football ») commence par l'un de ses mots
    regles["rubriques"] = {nom: [plat(m) for m in mots if plat(m)]
                           for nom, mots in (cfg.get("rubriques") or {}).items()}
    regles["cyclisme"] = re.compile(cfg["cyclisme"], re.I) if cfg.get("cyclisme") else None
    l = cfg.get("lieux") or {}
    regles["lieux"] = {
        "ordre": l.get("ordre", []),
        "parents": l.get("parents", {}),
        # noms de lieux sensibles à la casse : « Rennes » la ville, pas les rennes du Père Noël
        "motscles": {k: re.compile(v) for k, v in l.get("motscles", {}).items()},
        "chemin": re.compile(l["international_chemin"], re.I) if l.get("international_chemin") else None,
        "categorie": re.compile(l["international_categorie"], re.I) if l.get("international_categorie") else None,
    }
    return regles


def plat(t):
    """Sans accents ni majuscules : « Fútbol » → « futbol »."""
    return "".join(c for c in unicodedata.normalize("NFD", str(t)) if not unicodedata.combining(c)).lower().strip()


def ranger(regles, source, categories, lien):
    sections = [source["section"]]
    if not regles["rubriques"]:
        return sections
    # morceaux de l'adresse et des catégories : /sport/football-ligue-1/ → sport, football, ligue, 1
    morceaux = set(re.split(r"[^a-z0-9]+", plat(urlparse(lien).path + " " + " ".join(categories))))
    morceaux.discard("")
    for nom, mots in regles["rubriques"].items():
        if nom not in sections and any(m.startswith(mot) for mot in mots for m in morceaux):
            sections.append(nom)
    return sections


def localiser(regles, source, titre, resume, categories, lien):
    L = regles["lieux"]
    trouves = set()
    if source.get("lieu"):
        trouves.add(source["lieu"])
    texte_a = " ".join([titre, resume] + categories)
    for nom, rx in L["motscles"].items():
        if rx.search(texte_a):
            trouves.add(nom)
    if (L["chemin"] and L["chemin"].search(urlparse(lien).path)) or (
            L["categorie"] and any(L["categorie"].search(c.strip()) for c in categories)):
        trouves.add("International")
    return completer_lieux(L, trouves, source.get("lieu_par_defaut"))


def completer_lieux(L, trouves, defaut=None):
    for nom in list(trouves):
        p = L["parents"].get(nom)
        while p:
            trouves.add(p)
            p = L["parents"].get(p)
    if defaut and not trouves & {"International", "France"}:
        trouves.add(defaut)
    return [n for n in L["ordre"] if n in trouves]


def est_pub(regles, titre, categories, lien):
    if any(r.search(titre) for r in regles["titre"]):
        return True
    if any(r.search(c) for r in regles["categorie"] for c in categories):
        return True
    return any(r.search(urlparse(lien).path) for r in regles["lien"])


MOTS_VIDES = set("""
les des une un le la de du et en au aux pour par sur dans avec sans est sont a ont qui que quoi dont plus
moins ce cette ces son sa ses leur leurs il elle ils elles on nous vous je tu ne pas apres avant entre contre
vers chez comme mais ou donc car tout tous toute toutes etre avoir fait faire va vont deux trois selon face
direct video videos photos qu ete aussi encore deja tres bien peut dit
annee annonce annonces nouveau nouvel nouvelle bande trailer officiel prolonge apres
the of and to in for on at is are with from by its it as be has have was after over new says
el los las del y un una por con para se su al lo mas
""".split())
ANNEE = re.compile(r"^(19|20)\d\d$")
SIMILAIRE = 0.3          # cosinus moyen minimal entre un article et ceux du sujet
FENETRE_SUJET = 36 * 3600


def mots_sujet(t):
    return [m[:7] for m in re.findall(r"[a-z0-9]+", plat(t)) if len(m) > 2 and m not in MOTS_VIDES and not ANNEE.match(m)]


def grouper(articles):
    """Rassemble les articles qui parlent du même sujet dans des sources différentes.
    Chacun reçoit "sujet" (identifiant de l'article le plus récent du groupe) ; l'app n'affiche
    qu'une carte par sujet. Ressemblance : cosinus tf-idf du titre et du début du résumé."""
    import math
    from collections import Counter
    docs = []
    for a in articles:
        c = Counter(mots_sujet(a["titre"]))
        for m in mots_sujet(a["resume"][:300]):
            c[m] += 0.5
        docs.append(c)
    df = Counter(m for c in docs for m in c)
    n = len(docs)
    vecteurs = []
    for c in docs:
        v = {m: x * math.log(n / df[m]) for m, x in c.items() if df[m] > 1}
        norme = math.sqrt(sum(x * x for x in v.values())) or 1
        vecteurs.append({m: x / norme for m, x in v.items()})

    def cos(a, b):
        if len(a) > len(b):
            a, b = b, a
        return sum(x * b.get(m, 0) for m, x in a.items())

    titres = [set(mots_sujet(a["titre"])) for a in articles]
    temps = [datetime.fromisoformat(a["date"]).timestamp() for a in articles]
    groupes = []
    for i in range(n):                                   # du plus récent au plus ancien
        meilleur, score = None, 0
        for g in groupes:
            if temps[g[0]] - temps[i] > FENETRE_SUJET:
                continue
            sims = [cos(vecteurs[i], vecteurs[j]) for j in g]
            moyenne = sum(sims) / len(sims)
            meme_source = any(articles[j]["source"] == articles[i]["source"] for j in g)
            seuil = SIMILAIRE * (1.6 if meme_source else 1)  # une source qui décline son sujet : plus exigeant
            communs = max(len(titres[i] & titres[j]) for j in g)   # au moins deux mots du titre en commun
            if communs >= 2 and min(sims) >= SIMILAIRE * 0.6 and moyenne >= seuil and moyenne > score:
                meilleur, score = g, moyenne
        if meilleur:
            meilleur.append(i)
        else:
            groupes.append([i])
    for g in groupes:
        if len({articles[j]["source"] for j in g}) > 1:   # un sujet, c'est au moins deux sources
            for j in g:
                articles[j]["sujet"] = articles[g[0]]["id"]


def lister_comptes():
    """Les comptes, dans l'ordre alphabétique : {nom: config}."""
    comptes = {}
    for nom in sorted(os.listdir(COMPTES)):
        chemin = os.path.join(COMPTES, nom, "flux.json")
        if NOM_COMPTE.match(nom) and os.path.isfile(chemin):
            with open(chemin, encoding="utf-8") as f:
                comptes[nom] = json.load(f)
    if not comptes:
        raise SystemExit("Aucun compte : crée comptes/<nom>/flux.json")
    return comptes


def collecter_compte(cfg, bruts):
    reg = cfg.get("reglages", {})
    regles = compiler_regles(cfg)
    limite = datetime.now(timezone.utc) - timedelta(days=reg.get("jours", 4))
    maxi = reg.get("max_par_source", 40)

    articles, vus, sources = [], {}, []
    for source in cfg["flux"]:
        arts, ecartes, erreur = [], 0, None
        try:
            brut = bruts[source["url"]]
            if isinstance(brut, Exception):
                raise brut
            arts, ecartes = lire_flux(brut, source, regles, limite, maxi)
        except Exception as e:                                # un flux en panne n'arrête pas les autres
            erreur = "%s: %s" % (e.__class__.__name__, str(e)[:120])
        sources.append({"nom": source["nom"], "section": source["section"], "url": source["url"],
                        "lieu": source.get("lieu"), "ok": erreur is None,
                        "nb": len(arts), "ecartes": ecartes, "erreur": erreur})
        for a in arts:
            deja = vus.get(a["id"])
            if deja is None:
                vus[a["id"]] = a
                articles.append(a)
            else:   # même article dans deux flux (ex. Le Monde et Le Monde Bretagne) : on cumule lieux et thèmes
                deja["lieux"] = completer_lieux(regles["lieux"], set(deja["lieux"]) | set(a["lieux"]))
                deja["sections"] += [x for x in a["sections"] if x not in deja["sections"]]
    articles.sort(key=lambda a: a["date"], reverse=True)
    grouper(articles)

    return {
        "genere": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "sections": cfg.get("sections") or sorted({s["section"] for s in cfg["flux"]}),
        "rubriques": cfg.get("rubriques") or {},
        "lieux": regles["lieux"]["ordre"],
        "parents": regles["lieux"]["parents"],
        "sources": sources,
        "articles": articles,
    }


def echanger(dossier, remplir):
    """Remplit un dossier neuf puis le met à la place de l'ancien d'un bloc."""
    tmp, ancien = dossier + ".tmp", dossier + ".ancien"
    shutil.rmtree(tmp, ignore_errors=True)
    os.makedirs(tmp)
    remplir(tmp)
    shutil.rmtree(ancien, ignore_errors=True)
    if os.path.exists(dossier):
        os.rename(dossier, ancien)
    os.rename(tmp, dossier)
    shutil.rmtree(ancien, ignore_errors=True)


def collecter():
    comptes = lister_comptes()

    # chaque adresse n'est téléchargée qu'une fois, même suivie par plusieurs comptes
    urls = sorted({s["url"] for cfg in comptes.values() for s in cfg["flux"]})

    def une(url):
        try:
            return url, telecharger(url)
        except Exception as e:
            return url, e

    with ThreadPoolExecutor(8) as ex:
        bruts = dict(ex.map(une, urls))

    resultats = {nom: collecter_compte(cfg, bruts) for nom, cfg in comptes.items()}

    # contenus complets : un fichier par article, communs à tous les comptes
    contenus = {}
    for donnees in resultats.values():
        for a in donnees["articles"]:
            c = a.pop("_contenu")
            if c:
                contenus[a["id"]] = c

    def ecrire_contenus(tmp):
        for id_, c in contenus.items():
            with open(os.path.join(tmp, id_ + ".html"), "w", encoding="utf-8") as f:
                f.write(c)

    def ecrire_donnees(tmp):
        for nom, donnees in resultats.items():
            os.makedirs(os.path.join(tmp, nom))
            with open(os.path.join(tmp, nom, "articles.json"), "w", encoding="utf-8") as f:
                json.dump(donnees, f, ensure_ascii=False, separators=(",", ":"))

    echanger(os.path.join(PUBLIC, "contenu"), ecrire_contenus)
    echanger(os.path.join(PUBLIC, "donnees"), ecrire_donnees)
    ancien = os.path.join(PUBLIC, "articles.json")      # ancienne version, un seul compte
    if os.path.exists(ancien):
        os.remove(ancien)

    for nom, donnees in resultats.items():
        sources = donnees["sources"]
        pannes = [s for s in sources if not s["ok"]]
        print("[%s] %s : %d articles, %d éléments promo écartés%s" % (
            time.strftime("%H:%M"), nom, len(donnees["articles"]), sum(s["ecartes"] for s in sources),
            (", en panne : " + ", ".join(s["nom"] for s in pannes)) if pannes else ""), flush=True)
    return resultats


# ------------------------------------------------------------------- serveur

verrou = threading.Lock()
dernier = [0.0]


def rafraichir():
    with verrou:                       # deux demandes simultanées n'en font qu'une
        if time.time() - dernier[0] < 60:
            return
        collecter()
        dernier[0] = time.time()


class Gestionnaire(SimpleHTTPRequestHandler):
    compte = None

    def do_GET(self):
        chemin = urlparse(self.path).path
        if chemin == "/api/articles":           # comme en ligne : les articles du compte connecté
            self.path = "/donnees/%s/articles.json" % self.compte
        elif chemin == "/api/moi":
            corps = json.dumps({"compte": self.compte, "email": None, "local": True}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(corps)))
            self.end_headers()
            self.wfile.write(corps)
            return
        elif chemin.startswith("/donnees/"):     # jamais en direct, comme en ligne
            self.send_error(404)
            return
        super().do_GET()

    def do_POST(self):
        if self.path != "/api/rafraichir":
            self.send_error(404)
            return
        try:
            rafraichir()
            self.send_response(204)
        except Exception as e:
            self.send_response(500)
            print("Erreur de collecte :", e, file=sys.stderr)
        self.end_headers()

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def log_message(self, *args):
        pass


def adresse_locale():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("10.255.255.255", 1))           # aucun paquet n'est envoyé
        return s.getsockname()[0]
    except OSError:
        return None
    finally:
        s.close()


def servir(port):
    comptes = lister_comptes()
    compte = os.environ.get("COMPTE") or next(iter(comptes))
    if compte not in comptes:
        raise SystemExit("Compte inconnu : %s (comptes : %s)" % (compte, ", ".join(comptes)))
    Gestionnaire.compte = compte
    rafraichir()

    def boucle():
        minutes = comptes[compte].get("reglages", {}).get("rafraichir_minutes", 15)
        while True:
            time.sleep(minutes * 60)
            try:
                rafraichir()
            except Exception as e:
                print("Erreur de collecte :", e, file=sys.stderr)

    threading.Thread(target=boucle, daemon=True).start()
    serveur = ThreadingHTTPServer(("0.0.0.0", port), partial(Gestionnaire, directory=PUBLIC))
    ip = adresse_locale()
    print("\nFil actu prêt, compte « %s » :" % compte)
    print("  sur ce Mac        http://localhost:%d" % port)
    if ip:
        print("  sur le téléphone  http://%s:%d   (même wifi)" % (ip, port))
    print("Ctrl+C pour arrêter.\n", flush=True)
    try:
        serveur.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("commande", nargs="?", default="servir", choices=["servir", "collecter"])
    p.add_argument("--port", type=int, default=int(os.environ.get("PORT", 8642)))
    args = p.parse_args()
    if args.commande == "collecter":
        collecter()
    else:
        servir(args.port)

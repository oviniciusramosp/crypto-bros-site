import { mkdir, readFile, writeFile } from 'node:fs/promises';

const site = 'https://crypto-bros.com';
const slug = 'calculadora-de-liquidacao';
const canonical = `${site}/${slug}/`;
const title = 'Calculadora de Liquidação | Crypto Bros';
const description = 'Estime o preço de liquidação das suas posições em futuros e simule altas ou quedas na sua carteira.';
const image = `${site}/assets/og-liquidacao.jpg`;
const imageAlt = 'Calculadora de Liquidação do Crypto Bros, com uma calculadora grafite e um gráfico de preços em laranja.';
const head = `<!-- Page metadata -->
    <title>${title}</title>
    <meta name="description" content="${description}" />
    <link rel="canonical" href="${canonical}" />
    <meta property="og:type" content="website" />
    <meta property="og:site_name" content="Crypto Bros" />
    <meta property="og:title" content="${title}" />
    <meta property="og:description" content="${description}" />
    <meta property="og:url" content="${canonical}" />
    <meta property="og:image" content="${image}" />
    <meta property="og:image:type" content="image/jpeg" />
    <meta property="og:image:width" content="1200" />
    <meta property="og:image:height" content="630" />
    <meta property="og:image:alt" content="${imageAlt}" />
    <meta property="og:locale" content="pt_BR" />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="${title}" />
    <meta name="twitter:description" content="${description}" />
    <meta name="twitter:image" content="${image}" />
    <meta name="twitter:image:alt" content="${imageAlt}" />
    <!-- End page metadata -->`;

const template = await readFile(new URL('../index.html', import.meta.url), 'utf8');
const metadata = /<!-- Page metadata -->[\s\S]*?<!-- End page metadata -->/;
if (!metadata.test(template)) throw new Error('Page metadata markers missing from index.html');

const output = new URL(`../${slug}/`, import.meta.url);
await mkdir(output, { recursive: true });
await writeFile(new URL('index.html', output), template.replace(metadata, head));

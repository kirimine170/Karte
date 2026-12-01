export const css = `
:root { color-scheme: light; font-family: system-ui, sans-serif; color: #202c29; background: #f7f8f5; }
* { box-sizing: border-box; }
body { margin: 0; line-height: 1.65; }
header { background: #fff; border-bottom: 1px solid #d8e0da; }
nav, main { max-width: 52rem; margin: auto; padding: 1rem 1.25rem; }
nav { display: flex; align-items: center; justify-content: space-between; gap: 1rem; }
nav a { font-size: 1.25rem; font-weight: 750; text-decoration: none; }
main { padding-block: 2rem 3rem; overflow-wrap: anywhere; }
h1, h2 { line-height: 1.35; margin: 0 0 .65rem; }
a { color: #145745; }
label { display: block; margin-bottom: .4rem; }
.search { display: flex; gap: .5rem; }
input, button { font: inherit; padding: .5rem .8rem; border-radius: .35rem; }
input { flex: 1; min-width: 0; border: 1px solid #768781; background: #fff; }
button { border: 1px solid #185947; background: #185947; color: #fff; cursor: pointer; }
nav button { background: #fff; color: #185947; }
.results { list-style: none; padding: 0; }
.results > li, article { background: #fff; border: 1px solid #d8e0da; border-radius: .5rem; padding: 1rem 1.25rem; margin-block: .8rem; }
.results h2 { font-size: 1.15rem; }
.results p { margin: .5rem 0 0; }
.meta { display: flex; flex-wrap: wrap; gap: .25rem 1rem; color: #42564e; font-size: .875rem; }
.meta div { display: flex; gap: .35rem; }
.meta dd { margin: 0; }
pre { overflow: auto; background: #edf2ee; padding: .8rem; }
article { overflow-x: auto; }
table { border-collapse: collapse; }
td, th { padding: .25rem .5rem; border: 1px solid #d8e0da; }
`;

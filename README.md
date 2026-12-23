# DroneMap PT

Mapa pessoal para consultar as zonas geográficas UAS de Portugal, com os dados oficiais da ANAC (<https://dnt.anac.pt/>).

## Usar

```
node server.js        (ou duplo clique em iniciar.bat)
```

Abre <http://localhost:8765>. Requer Node 18+; não há dependências para instalar.

- Clica no mapa, pesquisa uma morada ou usa a tua localização.
- A app diz que zonas se aplicam ao ponto (a mais restritiva decide), mostra a mensagem oficial, uma explicação em linguagem simples, limites de altitude, validade e contactos da entidade.
- Avisa de zonas a menos de 500 m do ponto.
- "Data do voo" aplica a validade das zonas temporárias (NOTAM).
- O link do browser guarda a vista e o ponto, para partilhar.

## Usar no telemóvel (versão completa)

A pasta `public/` é um site estático pronto a publicar: mapa de ruas, pesquisa de moradas, GPS, instalável como app e com dados da ANAC atualizados de 3 em 3 horas. O workflow `.github/workflows/publicar.yml` descarrega os dados e publica no GitHub Pages (HTTPS, necessário para o GPS).

1. Cria um repositório novo no GitHub (público: o GitHub Pages gratuito exige-o; o repositório não contém nada sensível).
2. Na pasta do projeto:
   ```
   git init -b main
   git add .
   git commit -m "DroneMap PT"
   git remote add origin https://github.com/<utilizador>/<repositorio>.git
   git push -u origin main
   ```
3. No GitHub: **Actions → "Atualizar dados da ANAC e publicar" → Run workflow** (cria o ramo `gh-pages`); depois **Settings → Pages → Source: Deploy from a branch → `gh-pages` / `(root)`**.4. O endereço fica `https://<utilizador>.github.io/<repositorio>/`.
5. No telemóvel: Android/Chrome → menu ⋮ → *Instalar aplicação*; iPhone/Safari → Partilhar → *Adicionar ao ecrã principal*.

Notas:
- Se a ANAC estiver inacessível o workflow falha e o site anterior continua online; a app avisa quando os dados têm 3 ou mais dias.
- Sem rede, a app abre com a última cópia dos dados (o mapa de ruas precisa de rede).
- Os mosaicos do OpenStreetMap são gratuitos para uso pessoal e leve; para muito tráfego é preciso outro fornecedor (a política do OSM não permite uso intensivo).
- A pesquisa de moradas (Nominatim) envia o texto escrito ao OpenStreetMap; o GPS só é lido no teu aparelho.
- Dados da ANAC: a ANAC recusa (HTTP 403) os servidores do GitHub desde 16/12/2026, por isso uma tarefa agendada do Windows ("DroneMap - dados ANAC", de 3 em 3 horas) corre `node scripts/sync-anac.mjs`, que envia as zonas para `data-anac/`; o workflow usa essa cópia quando a ANAC recusa. Registo: `sync-anac.log`.
- Locais para voar: `node scripts/update-places.mjs --force` (a publicação renova a lista de 7 em 7 dias).
- Ícones: `python scripts/make_icons.py`. Dados locais para testar o modo estático: `node scripts/update-data.mjs`.

## Como funciona

- `server.js` descarrega `https://dnt.anac.pt/index.php?action=download-json` (a ANAC não permite CORS, daí o proxy), guarda em `data/zones.json` e atualiza no máximo de hora a hora. Se a ANAC estiver inacessível, usa a última cópia.
- `public/app.js` faz toda a análise no browser (ponto-em-polígono, distância às fronteiras). Zonas circulares são convertidas em polígonos.
- A zona `PT00003` ("Condições nacionais") cobre o país todo e é mostrada como aviso geral, não como zona.

## Privacidade

O servidor só escuta em `127.0.0.1`. A pesquisa de moradas envia o texto escrito ao Nominatim (OpenStreetMap) e o mapa carrega mosaicos do OpenStreetMap/Esri. A lista de "Locais para voar aqui perto" (OpenStreetMap) vem com a app; para as fotos, as coordenadas de cada local mostrado são enviadas ao Wikimedia Commons.

## Aviso

Ferramenta informativa, sem valor legal. O mapa não cobre tudo (restrições nacionais, perigo de incêndio, propriedade privada…). Confirma sempre na fonte oficial.

insert into public.inspo_themes (id,label,keywords,position) values
('image', 'Image & generative video', array['midjourney','kling','runway','runwayml','sora','pika','comfyui','comfy ui','stable diffusion','ideogram','flux','hunyuan','seedance','hailuo','openart','fal.ai','fal mcp','dream machine','text-to-video','text to video','image-to-video','concept art','art director','gen-3','vidu','leonardo.ai']::text[], 5),
('design', 'Design & UI', array['figma','ui','ux','typography','design system','interface','wallpaper','branding','logo','dribbble','design','animation','css','layout']::text[], 1),
('dev', 'Dev & code', array['github','typescript','javascript','threejs','three.js','python','react','swift','rust','c++','developer','software engineer','engineer','code','api','repo','frontend','backend','devops','shader','webgl']::text[], 2),
('product', 'Product & startups', array['startup','saas','product hunt','founder','co-founded','cofounded','co-founder','series a','product','ai-native','go to market','yc']::text[], 3),
('tools', 'Tools & apps', array['macos','ios','iphone','mac app','app store','notion','raycast','.app','application','tool','tools']::text[], 4),
('agents', 'AI & agents', array['agent','agents','llm','gpt','chatgpt','openai','anthropic','claude','gemini','llama','cursor.com','mcp','codex','prompt','ai','astra','artificial intelligence','machine learning']::text[], 0),
('other', 'Other', array[]::text[], 6)
on conflict (id) do nothing;

-- Clean up orphan recipe items and link Macchiato Honeycomb Crunch Cocoa ingredient
-- Generated on 2026-07-31T09:46:00

BEGIN;

-- Link Cocoa (id=59) for W15-HF-SW-CK and W15-FL-SW-CK recipe items
UPDATE public.recipe_items SET raw_ingredient_id = 59, ingredient_type = 'raw' WHERE id IN (72, 764);

-- Remove legacy unlinked 0g/duplicate recipe item rows
DELETE FROM public.recipe_items WHERE id IN (18, 83, 517, 775);

COMMIT;

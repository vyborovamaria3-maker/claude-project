-- migration: non-transactional
-- Build dashboard read indexes concurrently so active collector writes are not blocked.
-- DROP + CREATE makes a retry safe if a previous concurrent build was interrupted.
DROP INDEX CONCURRENTLY IF EXISTS idx_ip_relation_evidence_relation_created;
CREATE INDEX CONCURRENTLY idx_ip_relation_evidence_relation_created
  ON ip_relation_evidence(relation_id, created_at DESC);

DROP INDEX CONCURRENTLY IF EXISTS idx_ip_relation_active_source_weight;
CREATE INDEX CONCURRENTLY idx_ip_relation_active_source_weight
  ON ip_entity_relations(source_entity_id, weight DESC, id)
  WHERE valid_to IS NULL;

DROP INDEX CONCURRENTLY IF EXISTS idx_ip_relation_active_target_weight;
CREATE INDEX CONCURRENTLY idx_ip_relation_active_target_weight
  ON ip_entity_relations(target_entity_id, weight DESC, id)
  WHERE valid_to IS NULL;

DROP INDEX CONCURRENTLY IF EXISTS idx_ip_relation_active_target_source;
CREATE INDEX CONCURRENTLY idx_ip_relation_active_target_source
  ON ip_entity_relations(target_entity_id, source_entity_id)
  WHERE valid_to IS NULL;

DROP INDEX CONCURRENTLY IF EXISTS idx_ip_entity_profiles_influence;
CREATE INDEX CONCURRENTLY idx_ip_entity_profiles_influence
  ON ip_entity_profiles(influence_score DESC, entity_id)
  WHERE influence_score IS NOT NULL;

DROP INDEX CONCURRENTLY IF EXISTS idx_ip_embeddings_model_dimensions;
CREATE INDEX CONCURRENTLY idx_ip_embeddings_model_dimensions
  ON ip_entity_embeddings(model, dimensions);

DROP INDEX CONCURRENTLY IF EXISTS idx_ip_entities_type_id;
CREATE INDEX CONCURRENTLY idx_ip_entities_type_id
  ON ip_entities(type, id);
